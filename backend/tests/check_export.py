"""One-run check for FR-3.3 (data export). Uses temporary users and a temporary folder."""
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from fastapi import HTTPException, Response
from sqlalchemy import delete, select

from app.api import exports
from app.api.me import PreferencesUpdate, update_me
from app.api.projects import ProjectCreate, create_project
from app.api.saved_papers import PaperIn, save_paper
from app.db.models import Project, User
from app.db.session import SessionLocal
from app.main import app

A, B = "test_export_a", "test_export_b"
results = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


def setup(user, role, institution, project_names):
    with SessionLocal() as db:
        update_me(payload=PreferencesUpdate(
            academic_role=role, institution=institution,
            research_interests=["NLP"], citation_style="APA",
            enabled_sources=["arxiv"]), clerk_user_id=user, db=db)
    for name in project_names:
        with SessionLocal() as db:
            create_project(payload=ProjectCreate(name=name), clerk_user_id=user, db=db)


def save_sample(user, title):
    """Save one paper into the user's first project."""
    with SessionLocal() as db:
        project_id = db.scalar(
            select(Project.id)
            .join(User, Project.user_id == User.id)
            .where(User.clerk_user_id == user)
            .order_by(Project.created_at)
        )
    with SessionLocal() as db:
        return save_paper(
            project_id=project_id,
            payload=PaperIn(
                title=title,
                year=2024,
                sources=[{"source": "arxiv", "source_id": title}],
            ),
            response=Response(),
            clerk_user_id=user,
            db=db,
        )


def user_id(user):
    with SessionLocal() as db:
        return db.scalar(select(User.id).where(User.clerk_user_id == user))


def create(user):
    with SessionLocal() as db:
        return exports.create_export(clerk_user_id=user, db=db)


def download(user, export_id):
    """Return (200, response) or (error status, error detail)."""
    try:
        with SessionLocal() as db:
            return 200, exports.download_export(export_id=export_id,
                                                clerk_user_id=user, db=db)
    except HTTPException as error:
        return error.status_code, error.detail


def read_zip(response):
    with zipfile.ZipFile(response.path) as archive:
        names = archive.namelist()
        text = archive.read("data.json").decode("utf-8")
    return names, text, json.loads(text)


def age(path, seconds):
    moment = time.time() - seconds
    os.utime(path, (moment, moment))


def cleanup():
    with SessionLocal() as db:
        db.execute(delete(User).where(User.clerk_user_id.in_([A, B])))
        db.commit()


def refused_without_sign_in(method, path):
    request = urllib.request.Request("http://127.0.0.1:8000" + path, method=method)
    try:
        urllib.request.urlopen(request, timeout=10)
    except urllib.error.HTTPError as error:
        return error.code == 401
    except urllib.error.URLError:
        print("     (is the backend running?)")
    return False


real_root = exports.EXPORT_ROOT
cleanup()
with tempfile.TemporaryDirectory() as folder:
    exports.EXPORT_ROOT = Path(folder)
    try:
        setup(A, "Student A", "Alpha University", ["Alpha one", "Alpha two"])
        setup(B, "Student B", "Bravo University", ["Bravo secret"])
        save_sample(A, "Alpha Saved Paper")
        save_sample(B, "Bravo Saved Paper")

        made = create(A)
        left = (made.expires_at - datetime.now(timezone.utc)).total_seconds()
        check("export is created", isinstance(made.id, uuid.UUID))
        check("expires after 15 minutes", 880 <= left <= 901)

        status, response = download(A, made.id)
        check("owner can download", status == 200)
        headers = response.headers
        check("reply is a ZIP attachment", response.media_type == "application/zip"
              and "attachment" in headers.get("content-disposition", ""))
        check("browser is told not to cache it",
              "no-store" in headers.get("cache-control", ""))
        names, text, data = read_zip(response)
        check("ZIP holds only data.json", names == ["data.json"])
        check("JSON has a version and date",
              data.get("schema_version") == 1 and bool(data.get("exported_at")))
        check("JSON has only the agreed sections", set(data) == {
            "schema_version", "exported_at", "profile", "projects",
            "filter_presets", "papers", "analyses", "reports"})
        profile = data["profile"]
        check("profile is correct", profile["institution"] == "Alpha University"
              and profile["citation_style"] == "APA"
              and profile["enabled_sources"] == ["arxiv"])
        check("no account ids or extra profile fields", set(profile) == {
            "academic_role", "institution", "research_interests",
            "citation_style", "enabled_sources", "created_at"} and A not in text)
        check("own projects included",
              {p["name"] for p in data["projects"]} == {"Alpha one", "Alpha two"}
              and all(set(p) == {"id", "name", "created_at"} for p in data["projects"]))
        check("no other user's data", "Bravo" not in text and B not in text)
        check("own saved papers included",
              [p["title"] for p in data["papers"]] == ["Alpha Saved Paper"])
        check("saved papers carry their project, status and date",
              all(set(p) == {
                  "project_id", "title", "authors", "year", "venue", "type",
                  "language", "fields", "abstract", "doi", "arxiv_id",
                  "citation_count", "citation_source", "open_access",
                  "pdf_url", "url", "kinds", "field_tags", "sources",
                  "status", "saved_at"} for p in data["papers"])
              and data["papers"][0]["status"] == "metadata_only"
              and data["papers"][0]["project_id"] in
              {p["id"] for p in data["projects"]}
              and bool(data["papers"][0]["saved_at"]))
        check("unknown paper metadata stays unknown",
              data["papers"][0]["venue"] is None
              and data["papers"][0]["doi"] is None
              and data["papers"][0]["citation_count"] is None)
        check("later data types are still empty",
              data["analyses"] == [] and data["reports"] == [])

        foreign = download(B, made.id)
        unknown = download(B, uuid.uuid4())
        check("another user cannot download it", foreign[0] == 404)
        check("foreign and unknown look the same", foreign == unknown)
        other = create(B)
        _, other_text, _ = read_zip(download(B, other.id)[1])
        check("second user gets only own data",
              "Bravo secret" in other_text and "Alpha" not in other_text)

        saved = exports.export_path(user_id(A), made.id)
        age(saved, 14 * 60)
        check("still works at 14 minutes", download(A, made.id)[0] == 200)
        age(saved, 15 * 60 + 1)
        check("refused after 15 minutes", download(A, made.id)[0] == 410)
        check("expired file is removed", not saved.exists())

        stale = exports.export_path(user_id(B), other.id)
        age(stale, 60 * 60)
        create(A)
        check("old files are cleared on next export", not stale.exists())
    finally:
        exports.EXPORT_ROOT = real_root
        cleanup()

check("test users removed", user_id(A) is None and user_id(B) is None)
ignored = subprocess.run(["git", "check-ignore", "-q", "backend/var/users/x.zip"],
                         cwd=BACKEND.parent).returncode == 0
check("export folder is never committed", ignored)
paths = app.openapi()["paths"]
base = paths.get("/api/v1/me/exports", {})
check("create route replies 201", "201" in base.get("post", {}).get("responses", {}))
check("download route exists",
      "get" in paths.get("/api/v1/me/exports/{export_id}/download", {}))
check("create without sign-in refused",
      refused_without_sign_in("POST", "/api/v1/me/exports"))
check("download without sign-in refused",
      refused_without_sign_in("GET", f"/api/v1/me/exports/{uuid.uuid4()}/download"))

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
