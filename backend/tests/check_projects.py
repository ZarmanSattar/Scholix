"""One-run check for FR-SYS-3 (projects). Uses temporary test users."""
import fnmatch
import sys
import tempfile
import urllib.error
import urllib.request
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import HTTPException, Response
from pydantic import ValidationError
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.api.projects import (
    ProjectCreate,
    ProjectResponse,
    ProjectUpdate,
    create_project,
    delete_project,
    get_project,
    list_projects,
    rename_project,
)
from app.api.saved_papers import PaperIn, save_paper
from app.core.config import settings
from app.db.models import (
    Job,
    PaperFile,
    Passage,
    Project,
    SavedPaper,
    Summary,
    User,
)
from app.db.session import SessionLocal, engine
from app.main import app
from app.papers import storage, summary_keys

A, B = "test_proj_a", "test_proj_b"
results = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


def rejected(model=ProjectCreate, **body):
    try:
        model(**body)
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


def rename(user, project_id, name):
    """Return the renamed project, or (error status, error detail)."""
    try:
        with SessionLocal() as db:
            return show(rename_project(
                project_id=project_id, payload=ProjectUpdate(name=name),
                clerk_user_id=user, db=db))
    except HTTPException as error:
        return error.status_code, error.detail


def remove(user, project_id, db=None):
    """Return (status, detail) of deleting a project."""
    try:
        if db is not None:
            reply = delete_project(project_id=project_id, clerk_user_id=user,
                                   db=db)
        else:
            with SessionLocal() as own:
                reply = delete_project(project_id=project_id,
                                       clerk_user_id=user, db=own)
    except HTTPException as error:
        return error.status_code, error.detail
    return reply.status_code, None


class FakeCache:
    """Stands in for Redis, so the real cache is never touched."""

    keys: dict = {}
    down = False

    def scan_iter(self, match, count=None):
        if FakeCache.down:
            raise RuntimeError("cache unavailable")
        return iter([k for k in FakeCache.keys if fnmatch.fnmatchcase(k, match)])

    def delete(self, *keys):
        return sum(FakeCache.keys.pop(k, None) is not None for k in keys)

    def close(self):
        return None


def owner_of(project_id):
    with SessionLocal() as db:
        return db.scalar(select(Project.user_id).where(Project.id == project_id))


def fill(user, project_id):
    """Put one of everything in a project: rows, a PDF and two cached keys."""
    with SessionLocal() as db:
        paper_id = save_paper(
            project_id=project_id,
            payload=PaperIn(title="A paper", sources=[
                {"source": "arxiv", "source_id": str(project_id)}]),
            response=Response(), clerk_user_id=user, db=db).id
    owner = owner_of(project_id)
    path = storage.write_pdf(owner, project_id, paper_id, b"%PDF-1.4 test")
    marks = {"paper_hash": "f" * 64, "parser_version": "test"}
    with SessionLocal() as db:
        db.add_all([
            PaperFile(paper_id=paper_id, byte_size=13, pages=1, **marks),
            Passage(paper_id=paper_id, passage_id="p0000-aaaaaaaa", ordinal=0,
                    text="One.", coords=[], text_hash="e" * 64, **marks),
            Passage(paper_id=paper_id, passage_id="p0001-bbbbbbbb", ordinal=1,
                    text="Two.", coords=[], text_hash="d" * 64, **marks),
            Summary(paper_id=paper_id, level="tldr", mode="full_text",
                    summary_text="Short.", incomplete_fields=[],
                    source_anchors=[], provider="local", model="test",
                    provider_model="local:test", prompt_version="test",
                    **marks),
            Job(user_id=owner, project_id=project_id, paper_id=paper_id,
                kind="parse", state="completed"),
        ])
        db.commit()
    keys = [f"summary:{owner}:{project_id}:{level}"
            for level in ("tldr", "overview")]
    FakeCache.keys.update(dict.fromkeys(keys, "{}"))
    return {"project": project_id, "owner": owner, "paper": paper_id,
            "path": path, "keys": keys}


def contents(filled, db=None):
    """How much of a filled project is left: rows by table, file and keys."""
    if db is None:
        with SessionLocal() as own:
            return contents(filled, own)
    rows = [db.scalar(select(func.count()).select_from(Project).where(
                Project.id == filled["project"])),
            db.scalar(select(func.count()).select_from(SavedPaper).where(
                SavedPaper.id == filled["paper"]))]
    for table in (PaperFile, Passage, Summary, Job):
        rows.append(db.scalar(select(func.count()).select_from(table).where(
            table.paper_id == filled["paper"])))
    return (rows, filled["path"].is_file(),
            sum(key in FakeCache.keys for key in filled["keys"]))


ALL_THERE = ([1, 1, 1, 2, 1, 1], True, 2)
ALL_GONE = ([0, 0, 0, 0, 0, 0], False, 0)


def remove_while(state, user, filled):
    """Delete a project that has a job in this state.

    The job is only ever inside a transaction that is rolled back: the
    running backend shares this database, and its worker would take a
    queued job within moments.
    """
    with engine.connect() as connection:
        outer = connection.begin()
        try:
            with Session(bind=connection,
                         join_transaction_mode="create_savepoint") as db:
                db.add(Job(user_id=filled["owner"], paper_id=filled["paper"],
                           project_id=filled["project"], kind="parse",
                           state=state))
                db.commit()
                answer = remove(user, filled["project"], db)
                db.rollback()
                return answer, contents(filled, db)
        finally:
            outer.rollback()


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


real_paper_root = settings.paper_root
real_client = summary_keys.client
paper_folder = tempfile.TemporaryDirectory()
cleanup()
try:
    settings.paper_root = Path(paper_folder.name)
    summary_keys.client = FakeCache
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

    # ---- rename
    renamed = rename(A, first["id"], "  Gap review  ")
    check("rename works and trims",
          renamed == {**first, "name": "Gap review"})
    names = {p["id"]: p["name"] for p in listing(A)}
    check("a new name is kept after reload, and only that one changes",
          names == {first["id"]: "Gap review", second["id"]: "Survey",
                    long_name["id"]: "x" * 200})
    for label, body in (
        ("an empty name", {"name": ""}),
        ("a spaces-only name", {"name": "   \t  "}),
        ("201 characters", {"name": "x" * 201}),
        ("line breaks", {"name": "a\nb"}),
        ("a null character", {"name": "a\x00b"}),
        ("a non-text name", {"name": 123}),
        ("extra fields", {"name": "x", "user_id": str(uuid.uuid4())}),
    ):
        check(f"rename refuses {label}", rejected(ProjectUpdate, **body))
    foreign = rename(A, mine["id"], "Taken over")
    check("renaming a foreign or unknown project gives the same 404",
          foreign == rename(A, uuid.uuid4(), "Taken over")
          == (404, "Project not found"))
    check("a refused rename changes nothing",
          {p["id"]: p["name"] for p in listing(A)} == names
          and [p["name"] for p in listing(B)] == ["Private B"])

    # ---- delete
    doomed = fill(A, first["id"])
    kept = fill(A, second["id"])
    theirs = fill(B, mine["id"])
    check("the projects are full before anything is deleted",
          contents(doomed) == contents(kept) == contents(theirs) == ALL_THERE)

    busy = ("A paper in this project is still being read or summarised. "
            "Wait for it to finish, or cancel it first.")
    with_job = ([1, 1, 1, 2, 1, 2], True, 2)
    for state in ("queued", "running"):
        check(f"a {state} job refuses the delete and nothing is deleted",
              remove_while(state, A, doomed) == ((409, busy), with_job))

    foreign = remove(A, mine["id"])
    check("deleting a foreign or unknown project gives the same 404",
          foreign == remove(A, uuid.uuid4()) == (404, "Project not found"))
    check("deleting a project replies 204",
          remove(A, first["id"]) == (204, None))
    check("its rows, PDF and cached summaries are all gone",
          contents(doomed) == ALL_GONE)
    check("its folder is gone",
          not (storage.user_folder(doomed["owner"]) / "projects"
               / str(first["id"])).exists())
    check("it is no longer listed",
          {p["id"] for p in listing(A)} == {second["id"], long_name["id"]})
    check("the same user's other project is untouched",
          contents(kept) == ALL_THERE)
    check("another user's project is untouched",
          contents(theirs) == ALL_THERE
          and [p["id"] for p in listing(B)] == [mine["id"]])

    FakeCache.down = True
    try:
        answer = remove(A, second["id"])
    finally:
        FakeCache.down = False
    check("a cache that is down does not stop a delete",
          answer == (204, None)
          and contents(kept) == ([0, 0, 0, 0, 0, 0], False, 2))

    stuck = fill(A, long_name["id"])
    real_rmtree = storage.shutil.rmtree

    def failing_rmtree(*args, **kwargs):
        raise OSError("in use")

    storage.shutil.rmtree = failing_rmtree
    try:
        answer = remove(A, long_name["id"])
    finally:
        storage.shutil.rmtree = real_rmtree
    check("a folder that cannot be removed does not stop a delete",
          answer == (204, None)
          and contents(stuck) == ([0, 0, 0, 0, 0, 0], True, 0))
    check("the last project can be deleted, leaving none", listing(A) == [])
finally:
    settings.paper_root = real_paper_root
    summary_keys.client = real_client
    cleanup()
    paper_folder.cleanup()

check("test data removed", count_test_projects() == 0)
paths = app.openapi()["paths"]
base = paths.get("/api/v1/projects", {})
check("list and create routes exist", "get" in base and "post" in base)
check("create replies 201", "201" in base.get("post", {}).get("responses", {}))
check("open route exists", "get" in paths.get("/api/v1/projects/{project_id}", {}))
check("rename and delete routes exist",
      "200" in paths["/api/v1/projects/{project_id}"].get(
          "patch", {}).get("responses", {})
      and "204" in paths["/api/v1/projects/{project_id}"].get(
          "delete", {}).get("responses", {}))
check("rename without sign-in refused",
      refused_without_sign_in("PATCH", f"/api/v1/projects/{uuid.uuid4()}",
                              b'{"name":"x"}'))
check("delete without sign-in refused",
      refused_without_sign_in("DELETE", f"/api/v1/projects/{uuid.uuid4()}"))
check("list without sign-in refused",
      refused_without_sign_in("GET", "/api/v1/projects"))
check("create without sign-in refused",
      refused_without_sign_in("POST", "/api/v1/projects", b'{"name":"x"}'))
check("open without sign-in refused",
      refused_without_sign_in("GET", f"/api/v1/projects/{uuid.uuid4()}"))

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
