"""One-run check for FR-SYS-3 (projects). Uses temporary test users."""
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import delete, func, select

from app.api.projects import (
    ProjectCreate,
    ProjectResponse,
    create_project,
    get_project,
    list_projects,
)
from app.db.models import Project, User
from app.db.session import SessionLocal
from app.main import app

A, B = "test_proj_a", "test_proj_b"
results = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


def rejected(**body):
    try:
        ProjectCreate(**body)
    except ValidationError:
        return True
    return False


def show(project):
    return ProjectResponse.model_validate(project).model_dump()


def create(user, name):
    with SessionLocal() as db:
        return show(create_project(payload=ProjectCreate(name=name),
                                   clerk_user_id=user, db=db))


def listing(user):
    with SessionLocal() as db:
        return [show(p) for p in list_projects(clerk_user_id=user, db=db)]


def open_error(user, project_id):
    try:
        with SessionLocal() as db:
            get_project(project_id=project_id, clerk_user_id=user, db=db)
    except HTTPException as error:
        return error.status_code, error.detail
    return None


def count_test_projects():
    with SessionLocal() as db:
        return db.scalar(select(func.count()).select_from(Project).join(
            User, User.id == Project.user_id).where(User.clerk_user_id.in_([A, B])))


def cleanup():
    with SessionLocal() as db:
        db.execute(delete(User).where(User.clerk_user_id.in_([A, B])))
        db.commit()


def refused_without_sign_in(method, path, body=None):
    request = urllib.request.Request("http://127.0.0.1:8000" + path, data=body,
                                     method=method,
                                     headers={"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(request, timeout=10)
    except urllib.error.HTTPError as error:
        return error.code == 401
    except urllib.error.URLError:
        print("     (is the backend running?)")
    return False


cleanup()
try:
    check("new user has no projects", listing(A) == [])
    first = create(A, "  Gap study  ")
    check("project is created with trimmed name", first["name"] == "Gap study")
    check("reply shows only id, name and date",
          set(first) == {"id", "name", "created_at"})
    second = create(A, "Survey")
    check("projects stay saved after reload",
          {p["id"] for p in listing(A)} == {first["id"], second["id"]})
    check("newest project is listed first",
          [p["name"] for p in listing(A)] == ["Survey", "Gap study"])
    long_name = create(A, "  " + "x" * 200 + "  ")
    check("200 character name allowed", long_name["name"] == "x" * 200)

    mine = create(B, "Private B")
    check("another user sees only own projects",
          [p["id"] for p in listing(B)] == [mine["id"]])
    check("other projects are not shown to first user",
          mine["id"] not in {p["id"] for p in listing(A)})
    with SessionLocal() as db:
        opened = show(get_project(project_id=first["id"], clerk_user_id=A, db=db))
    check("owner can open own project", opened["name"] == "Gap study")
    foreign = open_error(B, first["id"])
    missing = open_error(B, uuid.uuid4())
    check("another user's project is hidden", foreign is not None and foreign[0] == 404)
    check("hidden and missing look the same", foreign == missing)

    before = count_test_projects()
    check("empty name rejected", rejected(name=""))
    check("spaces-only name rejected", rejected(name="   \t  "))
    check("201 character name rejected", rejected(name="x" * 201))
    check("line breaks inside a name rejected", rejected(name="a\nb"))
    check("null character rejected", rejected(name="a\x00b"))
    check("non-text name rejected", rejected(name=123))
    check("missing name rejected", rejected())
    check("owner cannot be sent", rejected(name="x", user_id=str(uuid.uuid4())))
    check("rejected names save nothing", count_test_projects() == before)
finally:
    cleanup()

check("test data removed", count_test_projects() == 0)
paths = app.openapi()["paths"]
base = paths.get("/api/v1/projects", {})
check("list and create routes exist", "get" in base and "post" in base)
check("create replies 201", "201" in base.get("post", {}).get("responses", {}))
check("open route exists", "get" in paths.get("/api/v1/projects/{project_id}", {}))
check("list without sign-in refused",
      refused_without_sign_in("GET", "/api/v1/projects"))
check("create without sign-in refused",
      refused_without_sign_in("POST", "/api/v1/projects", b'{"name":"x"}'))
check("open without sign-in refused",
      refused_without_sign_in("GET", f"/api/v1/projects/{uuid.uuid4()}"))

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
