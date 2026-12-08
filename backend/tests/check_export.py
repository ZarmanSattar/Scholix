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
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from fastapi import HTTPException, Response
from sqlalchemy import delete, select

from app.api import exports
from app.api.me import PreferencesUpdate, update_me
from app.api.projects import ProjectCreate, create_project
from app.api.saved_papers import PaperIn, save_paper
from app.core.config import settings
from app.db.models import PaperFile, Passage, Project, Summary, User
from app.db.session import SessionLocal
from app.main import app
from app.papers import storage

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


def attach_pdf(user, paper, data=None):
    """Record a PDF for this paper, and store its bytes when given."""
    if data is not None:
        storage.write_pdf(user_id(user), paper.project_id, paper.id, data)
    with SessionLocal() as db:
        db.add(PaperFile(paper_id=paper.id, paper_hash="f" * 64,
                         byte_size=len(data or b"gone"), pages=3,
                         parser_version="hidden-parser"))
        db.commit()


def add_passage(paper, passage_id, body):
    with SessionLocal() as db:
        db.add(Passage(paper_id=paper.id, passage_id=passage_id, ordinal=1,
                       section="2 Method > 2.1 Data", text=body, page=2,
                       coords=[], text_hash="e" * 64, paper_hash="f" * 64,
                       parser_version="hidden-parser"))
        db.commit()


def add_summary(paper, level, body, anchors=(), minutes=0):
    """One stored summary. Each gets its own prompt version, to be unique."""
    with SessionLocal() as db:
        db.add(Summary(
            paper_id=paper.id, level=level, mode="full_text",
            summary_text=body, problem="A problem.",
            incomplete_fields=["limitations"], source_anchors=list(anchors),
            provider="local", model="test-model",
            provider_model="hidden-provider-model",
            prompt_version=uuid.uuid4().hex[:12],
            parser_version="hidden-parser", paper_hash="f" * 64,
            created_at=datetime.now(timezone.utc)
            + timedelta(minutes=minutes)))
        db.commit()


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


def zip_files(response):
    """Every file in the ZIP, by name."""
    with zipfile.ZipFile(response.path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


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
real_paper_root = settings.paper_root
cleanup()
with (tempfile.TemporaryDirectory() as folder,
      tempfile.TemporaryDirectory() as paper_folder):
    exports.EXPORT_ROOT = Path(folder)
    settings.paper_root = Path(paper_folder)
    try:
        setup(A, "Student A", "Alpha University", ["Alpha one", "Alpha two"])
        setup(B, "Student B", "Bravo University", ["Bravo secret"])
        plain = save_sample(A, "Alpha Saved Paper")
        full = save_sample(A, "Alpha Full Paper")
        lost = save_sample(A, "Alpha Lost Paper")
        theirs = save_sample(B, "Bravo Saved Paper")

        a_pdf = b"%PDF-1.4 Alpha pdf bytes " + bytes(range(256)) * 40
        b_pdf = b"%PDF-1.4 Bravo pdf bytes " + bytes(range(256)) * 40
        attach_pdf(A, full, a_pdf)
        attach_pdf(A, lost)
        attach_pdf(B, theirs, b_pdf)
        # The same anchor in both papers, so a mix-up would show.
        add_passage(full, "p0001-aaaaaaaa", "Alpha passage text.")
        add_passage(theirs, "p0001-aaaaaaaa", "Bravo passage text.")
        add_passage(theirs, "p0002-bbbbbbbb", "Bravo other passage.")
        add_summary(full, "structured", "Alpha structured.", minutes=9)
        add_summary(full, "tldr", "Alpha old tldr.", minutes=-9)
        add_summary(full, "overview", "Alpha overview.", minutes=5)
        add_summary(full, "tldr", "Alpha new tldr.", anchors=[
            "p9999-deadbeef", "p0001-aaaaaaaa", "p0002-bbbbbbbb"])
        add_summary(theirs, "tldr", "Bravo summary.",
                    anchors=["p0001-aaaaaaaa"])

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
        pdf_name = f"pdfs/{full.id}.pdf"
        check("ZIP holds only data.json and the reader's own PDFs",
              sorted(names) == ["data.json", pdf_name])
        check("JSON has a version and date",
              data.get("schema_version") == 2 and bool(data.get("exported_at")))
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
              [p["title"] for p in data["papers"]] == [
                  "Alpha Lost Paper", "Alpha Full Paper", "Alpha Saved Paper"])
        by_id = {p["id"]: p for p in data["papers"]}
        plain_entry = by_id[str(plain.id)]
        full_entry = by_id[str(full.id)]
        lost_entry = by_id[str(lost.id)]
        check("saved papers carry their project, status and date",
              all(set(p) == {
                  "id", "project_id", "title", "authors", "year", "venue", "type",
                  "language", "fields", "abstract", "doi", "arxiv_id",
                  "citation_count", "citation_source", "open_access",
                  "pdf_url", "url", "kinds", "field_tags", "sources",
                  "status", "saved_at", "pdf", "summaries"}
                  and p["status"] == "metadata_only"
                  and p["project_id"] in {q["id"] for q in data["projects"]}
                  and bool(p["saved_at"]) for p in data["papers"]))
        check("unknown paper metadata stays unknown",
              all(p["venue"] is None and p["doi"] is None
                  and p["citation_count"] is None for p in data["papers"]))

        files = zip_files(response)
        pdf = full_entry["pdf"]
        check("an uploaded PDF is described",
              set(pdf) == {"file", "pages", "byte_size", "uploaded_at"}
              and pdf["file"] == pdf_name and pdf["pages"] == 3
              and pdf["byte_size"] == len(a_pdf) and bool(pdf["uploaded_at"]))
        check("and its exact bytes are in the ZIP",
              files.get(pdf_name) == a_pdf)
        check("a PDF missing from disk is said to be missing",
              lost_entry["pdf"]["file"] is None
              and lost_entry["pdf"]["pages"] == 3
              and f"pdfs/{lost.id}.pdf" not in files)
        check("a paper with no PDF and no summaries says so",
              plain_entry["pdf"] is None and plain_entry["summaries"] == [])
        written = full_entry["summaries"]
        check("summaries come in level order, newest first",
              [s["summary_text"] for s in written] == [
                  "Alpha new tldr.", "Alpha old tldr.", "Alpha overview.",
                  "Alpha structured."])
        check("summary sources resolve inside their own paper only",
              written[0]["sources"] == [
                  {"id": "p9999-deadbeef", "section": None, "page": None,
                   "text": None},
                  {"id": "p0001-aaaaaaaa", "section": "2 Method > 2.1 Data",
                   "page": 2, "text": "Alpha passage text."},
                  {"id": "p0002-bbbbbbbb", "section": None, "page": None,
                   "text": None}])
        check("summaries carry only the agreed fields",
              all(set(s) == {
                  "level", "mode", "summary_text", "problem", "methodology",
                  "results", "limitations", "incomplete_fields", "sources",
                  "provider", "model", "prompt_version", "written_at"}
                  for s in written)
              and "hidden-" not in text and "f" * 64 not in text)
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
        other_files = zip_files(download(B, other.id)[1])
        check("no PDF, summary or passage crosses between users",
              other_files.get(f"pdfs/{theirs.id}.pdf") == b_pdf
              and len(other_files) == 2
              and "Bravo summary." in other_text
              and "Bravo passage text." in other_text
              and all(b"Bravo" not in body for body in files.values())
              and all(b"Alpha" not in body for body in other_files.values()))

        real_open, broken = zipfile.ZipFile.open, []

        def failing_open(archive, name, mode="r", **kwargs):
            """A disk that gives out part way through a PDF."""
            target = real_open(archive, name, mode, **kwargs)
            if mode == "w" and str(getattr(name, "filename", "")).endswith(
                    ".pdf"):
                def write(chunk):
                    broken.append(type(target).write(target, chunk[:100]))
                    raise OSError("read failed")
                target.write = write
            return target

        zipfile.ZipFile.open = failing_open
        try:
            cut = create(A)
        finally:
            zipfile.ZipFile.open = real_open
        names, _, cut_data = read_zip(download(A, cut.id)[1])
        check("a PDF that fails part way is left out, not cut short",
              broken and names == ["data.json"]
              and all(not p["pdf"] or p["pdf"]["file"] is None
                      for p in cut_data["papers"]))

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
        settings.paper_root = real_paper_root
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
