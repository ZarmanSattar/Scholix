"""One-run check for "Save paper" (BR-3, FR-1.6, FR-3.5, FR-SYS-5).

Offline and safe: a temporary database, temporary users and fake keys.
Nothing is sent to any academic source.

    python backend/tests/check_saved.py
"""
import json
import sys
import tempfile
import threading
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from alembic import command
from alembic.config import Config
from pydantic import SecretStr, ValidationError
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import make_url

from app.core.config import settings

# Point the application at a throwaway database before anything else loads.
REAL_URL = settings.database_url
TEMP_DB = "scholix_saved_" + uuid.uuid4().hex[:12]
admin = create_engine(REAL_URL, isolation_level="AUTOCOMMIT")
with admin.connect() as connection:
    connection.execute(text(f'CREATE DATABASE "{TEMP_DB}"'))
settings.database_url = make_url(REAL_URL).set(database=TEMP_DB).render_as_string(
    hide_password=False)

results = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


def run():
    command.upgrade(Config(str(BACKEND / "alembic.ini")), "head")

    from fastapi import HTTPException, Response


    from app.api import deletion, exports, saved_papers
    from app.ai import vectors as fake_vectors

    # Account deletion now clears the user's vectors first. These checks
    # are about the database, so the vector store is stood in for and the
    # real one is never contacted.
    removed_vectors = []
    real_delete_user = fake_vectors.delete_user
    fake_vectors.delete_user = removed_vectors.append

    # The summary cache is stood in for too, so a Redis that is not
    # running cannot fail a check about the database. Saved and restored
    # the same way as the vector store above.
    from app.papers import summary_keys as fake_cache

    cleared_summary_keys = []
    real_reachable = fake_cache.reachable
    real_delete_keys = fake_cache.delete_user_keys
    fake_cache.reachable = lambda: True
    fake_cache.delete_user_keys = lambda user_id: cleared_summary_keys.append(
        str(user_id)
    )
    from app.api.me import get_me
    from app.api.projects import ProjectCreate, create_project
    from app.api.saved_papers import PaperIn, dedup_key, same_paper
    from app.db import session
    from app.db.models import SavedPaper
    from app.main import app

    if session.engine.url.database != TEMP_DB:
        raise SystemExit("Stopped: the temporary database is not in use.")

    real_keys = (settings.openalex_api_key, settings.semantic_scholar_api_key)
    settings.openalex_api_key = SecretStr("")
    settings.semantic_scholar_api_key = SecretStr("")

    A, B = "test_saved_a", "test_saved_b"

    def with_db(function, **kwargs):
        with session.SessionLocal() as db:
            return function(db=db, **kwargs)

    def project_for(user, name):
        return with_db(create_project, clerk_user_id=user,
                       payload=ProjectCreate(name=name))

    def body(title="A Paper", source="arxiv", source_id=None, **extra):
        """A result to save.

        The source id follows the title unless it is given, so two papers
        with different titles are never accidentally linked by a shared
        source id and each duplicate rule is tested on its own.
        """
        record = {
            "title": title,
            "sources": [{
                "source": source,
                "source_id": source_id if source_id is not None else title[:200],
            }],
        }
        record.update(extra)
        return record

    def save(project_id, record, user=A):
        """Return (status code, row), emulating the route's 201 default."""
        response = Response(status_code=201)
        with session.SessionLocal() as db:
            row = saved_papers.save_paper(
                project_id=project_id, payload=PaperIn(**record),
                response=response, clerk_user_id=user, db=db)
            return response.status_code, row

    def listing(project_id, user=A):
        return with_db(saved_papers.list_saved_papers,
                       clerk_user_id=user, project_id=project_id)

    def remove(project_id, paper_id, user=A):
        return with_db(saved_papers.remove_saved_paper, clerk_user_id=user,
                       project_id=project_id, paper_id=paper_id)

    def status_of(call):
        try:
            call()
        except HTTPException as error:
            return error.status_code
        return None

    def detail_of(call):
        try:
            call()
        except HTTPException as error:
            return error.detail
        return None

    def rejected(**record):
        try:
            PaperIn(**record)
        except ValidationError:
            return True
        return False

    def total_rows():
        with session.SessionLocal() as db:
            return db.execute(
                select(func.count()).select_from(SavedPaper)).scalar_one()

    try:
        with_db(get_me, clerk_user_id=A)
        with_db(get_me, clerk_user_id=B)
        one = project_for(A, "Project One")
        two = project_for(A, "Project Two")
        theirs = project_for(B, "Their Project")

        # ---- BR-3: only an explicit save, and saving twice is idempotent
        code, first = save(one.id, body("Attention Is All You Need",
                                        doi="10.1/attention"))
        check("a save returns 201", code == 201)
        check("the paper is stored", first.title == "Attention Is All You Need"
              and first.doi == "10.1/attention")
        check("status starts as metadata only",
              first.status == "metadata_only")
        code, again = save(one.id, body("Attention Is All You Need",
                                        doi="10.1/attention"))
        check("saving the same paper again returns 200", code == 200)
        check("saving twice leaves one entry",
              again.id == first.id and len(listing(one.id)) == 1)
        code, renamed = save(one.id, body("A Totally Different Title",
                                          doi="10.1/attention"))
        check("the first save is never overwritten",
              code == 200 and renamed.id == first.id
              and renamed.title == "Attention Is All You Need")

        # ---- each duplicate rule
        check("same DOI is the same paper",
              same_paper({"doi": "10.1/x"}, {"doi": "10.1/x"}))
        check("same arXiv id is the same paper",
              same_paper({"arxiv_id": "2301.1"}, {"arxiv_id": "2301.1"}))
        check("a shared source id is the same paper",
              same_paper(
                  {"sources": [{"source": "openalex", "source_id": "W1"}]},
                  {"sources": [{"source": "openalex", "source_id": "W1"}]}))
        check("the same id at a different source is not",
              not same_paper(
                  {"sources": [{"source": "openalex", "source_id": "W1"}]},
                  {"sources": [{"source": "crossref", "source_id": "W1"}]}))
        check("same title, year and first author is the same paper",
              same_paper(
                  {"title": "Deep Nets.", "year": 2020,
                   "authors": ["Maria Lopez"]},
                  {"title": "deep nets", "year": 2020,
                   "authors": ["Lopez, Maria"]}))
        check("a different year is a different paper",
              not same_paper(
                  {"title": "Deep Nets", "year": 2020, "authors": ["M. Lopez"]},
                  {"title": "Deep Nets", "year": 2021, "authors": ["M. Lopez"]}))
        check("an unknown year never matches on the description",
              not same_paper(
                  {"title": "Deep Nets", "year": None, "authors": ["M. Lopez"]},
                  {"title": "Deep Nets", "year": None, "authors": ["M. Lopez"]}))
        check("two different DOIs are never the same paper",
              not same_paper(
                  {"doi": "10.1/a", "arxiv_id": "2301.1",
                   "title": "Same Title", "year": 2020,
                   "authors": ["M. Lopez"],
                   "sources": [{"source": "openalex", "source_id": "W1"}]},
                  {"doi": "10.1/b", "arxiv_id": "2301.1",
                   "title": "Same Title", "year": 2020,
                   "authors": ["M. Lopez"],
                   "sources": [{"source": "openalex", "source_id": "W1"}]}))

        code, by_arxiv = save(one.id, body("Preprint Work", arxiv_id="2301.00001"))
        code_again, same_arxiv = save(
            one.id, body("Preprint Work Renamed", arxiv_id="2301.00001v3"))
        check("a save matched by arXiv id adds nothing",
              code_again == 200 and same_arxiv.id == by_arxiv.id)
        code, by_source = save(one.id, body("Source Matched",
                                            source="openalex",
                                            source_id="W99"))
        code_again, _ = save(one.id, body("Source Matched Again",
                                          source="openalex", source_id="W99"))
        check("a save matched by source id adds nothing", code_again == 200)
        code, described = save(one.id, body("Described Paper", year=2020,
                                            authors=["Maria Lopez"],
                                            source_id="d1"))
        code_again, _ = save(one.id, body("described paper.", year=2020,
                                          authors=["Lopez, Maria"],
                                          source_id="d2"))
        check("a save matched by description adds nothing", code_again == 200)
        code_a, left = save(one.id, body("Shared Title", year=2020,
                                         authors=["A Writer"],
                                         doi="10.2/left", source_id="L"))
        code_b, right = save(one.id, body("Shared Title", year=2020,
                                          authors=["A Writer"],
                                          doi="10.2/right", source_id="R"))
        check("papers with different DOIs stay separate",
              code_a == 201 and code_b == 201 and left.id != right.id)

        check("dedup keys name what matched",
              dedup_key({"doi": "10.1/x"}) == "doi:10.1/x"
              and dedup_key({"arxiv_id": "2301.1"}) == "arxiv:2301.1"
              and dedup_key({
                  "sources": [{"source": "arxiv", "source_id": "z"}]})
              == "src:arxiv:z"
              and dedup_key({"title": "A B", "year": 2020,
                             "authors": ["M. Lopez"]}).startswith("tya:"))
        long_key = dedup_key({"doi": "10.1/" + "x" * 400})
        check("a long dedup key is hashed to a safe length",
              len(long_key) <= 180 and long_key.startswith("doi:h:"))

        # ---- the same paper in two projects
        code, elsewhere = save(two.id, body("Attention Is All You Need",
                                            doi="10.1/attention"))
        check("the same paper can be saved in another project",
              code == 201 and elsewhere.id != first.id
              and len(listing(two.id)) == 1)
        check("newest first",
              [p.title for p in listing(one.id)][0] == "Shared Title")

        # ---- FR-SYS-5: ownership
        check("another user's project is not found",
              status_of(lambda: save(theirs.id, body("Sneaky"))) == 404)
        check("that refusal reveals nothing",
              detail_of(lambda: save(theirs.id, body("Sneaky")))
              == "Project not found")
        check("an unknown project is not found",
              status_of(lambda: save(uuid.uuid4(), body("Nowhere"))) == 404)
        check("another user cannot list the papers",
              status_of(lambda: listing(one.id, user=B)) == 404)
        check("another user cannot remove a paper",
              status_of(lambda: remove(one.id, first.id, user=B)) == 404)
        # Attention, Preprint Work, Source Matched, Described Paper and the
        # two Shared Title papers that differ by DOI.
        check("the papers are still there", len(listing(one.id)) == 6)

        def without_sign_in(method, path, data=None):
            """The running backend's answer with no token at all."""
            request = urllib.request.Request(
                f"http://127.0.0.1:8000{path}", data=data, method=method,
                headers={"Content-Type": "application/json"})
            try:
                urllib.request.urlopen(request, timeout=10)
            except urllib.error.HTTPError as error:
                return error.code
            except urllib.error.URLError:
                return None
            return 200

        papers_path = f"/api/v1/projects/{one.id}/papers"
        refusals = (
            without_sign_in("POST", papers_path, b'{"title": "No Token"}'),
            without_sign_in("GET", papers_path),
            without_sign_in("DELETE", f"{papers_path}/{uuid.uuid4()}"),
        )
        if None in refusals:
            print("     (is the backend running?)")
        check("saving, listing and removing all need a sign-in",
              refusals == (401, 401, 401))

        # ---- validation
        check("a title is required",
              rejected(sources=[{"source": "arxiv", "source_id": "x"}])
              and rejected(title="   ",
                           sources=[{"source": "arxiv", "source_id": "x"}]))
        check("at least one source is required",
              rejected(title="T") and rejected(title="T", sources=[]))
        check("only the four known sources are accepted",
              rejected(title="T",
                       sources=[{"source": "scopus", "source_id": "x"}]))
        check("a blank source id is refused",
              rejected(title="T",
                       sources=[{"source": "arxiv", "source_id": "  "}]))
        check("wrong types are refused",
              rejected(title=5,
                       sources=[{"source": "arxiv", "source_id": "x"}])
              and rejected(title="T", authors="not a list",
                           sources=[{"source": "arxiv", "source_id": "x"}])
              and rejected(title="T", sources="not a list"))
        check("the result's own id is ignored",
              PaperIn(**body("Ignored Id", id="doi:10.1/whatever")).stored()
              .get("id") is None)

        # ---- cutting instead of refusing
        cut = PaperIn(**body("T" * 5000, abstract="A" * 50000,
                             authors=["N" * 900] + [f"Writer {n}"
                                                    for n in range(1500)],
                             fields=[f"field {n}" for n in range(500)],
                             venue="V" * 2000)).stored()
        check("a long title is cut, not refused", len(cut["title"]) == 1000)
        check("a long abstract is cut", len(cut["abstract"]) == 20000)
        check("too many authors are cut, each one shortened",
              len(cut["authors"]) == 1000 and len(cut["authors"][0]) == 300)
        check("long lists are cut", len(cut["fields"]) == 100)
        check("a long venue is cut", len(cut["venue"]) == 500)
        code, big = save(one.id, body("T" * 5000, abstract="A" * 50000,
                                      source_id="big"))
        check("an over-long paper still saves", code == 201
              and len(big.title) == 1000)

        # ---- unsafe values
        unsafe = PaperIn(**body("Unsafe Links",
                                url="javascript:alert(1)",
                                pdf_url="data:text/html,<script>",
                                doi="not a doi",
                                arxiv_id="  ",
                                year=99999,
                                citation_count=-5,
                                citation_source="scopus")).stored()
        check("unsafe links become nothing",
              unsafe["url"] is None and unsafe["pdf_url"] is None)
        check("a bad DOI and arXiv id become nothing",
              unsafe["doi"] is None and unsafe["arxiv_id"] is None)
        check("numbers outside a sane range become nothing",
              unsafe["year"] is None and unsafe["citation_count"] is None)
        check("no count means no named source",
              unsafe["citation_source"] is None)
        safe = PaperIn(**body("Safe Links", url="https://example.org/a",
                              pdf_url="http://example.org/a.pdf",
                              doi="https://doi.org/10.5/ABC",
                              arxiv_id="arXiv:2301.00002v2",
                              citation_count=7,
                              citation_source="openalex")).stored()
        check("good links are kept",
              safe["url"] == "https://example.org/a"
              and safe["pdf_url"] == "http://example.org/a.pdf")
        check("identifiers are normalised",
              safe["doi"] == "10.5/abc" and safe["arxiv_id"] == "2301.00002")
        check("a real count keeps its source",
              safe["citation_count"] == 7
              and safe["citation_source"] == "openalex")
        nasty = PaperIn(**body("Bad\x00Title\x07Here",
                               venue="Ven\x00ue")).stored()
        check("control characters are stripped from stored text",
              "\x00" not in nasty["title"] and "\x07" not in nasty["title"]
              and "\x00" not in nasty["venue"])
        check("unknown metadata stays unknown",
              PaperIn(**body("Bare")).stored()["venue"] is None
              and PaperIn(**body("Bare")).stored()["year"] is None
              and PaperIn(**body("Bare")).stored()["open_access"] is None)

        # ---- the per-project limit
        crowded = project_for(A, "Crowded")
        with session.SessionLocal() as db:
            for number in range(499):
                db.add(SavedPaper(
                    project_id=crowded.id, dedup_key=f"doi:10.9/{number}",
                    title=f"Filler {number}", authors=[], fields=[], kinds=[],
                    field_tags=[],
                    sources=[{"source": "arxiv", "source_id": f"f{number}"}],
                    doi=f"10.9/{number}", status="metadata_only"))
            db.commit()
        code, _ = save(crowded.id, body("Number Five Hundred",
                                        doi="10.9/final"))
        check("the five hundredth paper still saves", code == 201)
        check("the next one is refused",
              status_of(lambda: save(crowded.id,
                                     body("Too Many", doi="10.9/over"))) == 409)
        check("that refusal says what to do",
              detail_of(lambda: save(crowded.id,
                                     body("Too Many", doi="10.9/over")))
              == "This project already has 500 saved papers. Remove one first.")
        check("a paper already saved is returned even when full",
              save(crowded.id, body("Number Five Hundred",
                                    doi="10.9/final"))[0] == 200)

        # ---- two saves at once
        race_project = project_for(A, "Race")
        outcomes = []
        barrier = threading.Barrier(2)

        def racer():
            barrier.wait()
            try:
                outcomes.append(save(race_project.id,
                                     body("Raced Paper", doi="10.3/race")))
            except Exception as error:  # noqa: BLE001 - recorded, not raised
                outcomes.append(("error", error))

        threads = [threading.Thread(target=racer) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        check("two saves at once make one entry",
              len(listing(race_project.id)) == 1)
        check("both saves are answered, one as already saved",
              len(outcomes) == 2
              and sorted(str(code) for code, _ in outcomes) == ["200", "201"])

        # ---- removing
        code, doomed = save(two.id, body("To Be Removed", doi="10.4/bye"))
        remove(two.id, doomed.id)
        check("a removed paper is gone",
              all(p.id != doomed.id for p in listing(two.id)))
        check("removing it again is not found",
              status_of(lambda: remove(two.id, doomed.id)) == 404)
        check("that refusal reveals nothing",
              detail_of(lambda: remove(two.id, uuid.uuid4()))
              == "Saved paper not found")
        check("a paper cannot be removed through another project",
              status_of(lambda: remove(one.id, elsewhere.id)) == 404)

        # ---- export
        folder = tempfile.mkdtemp(prefix="scholix-saved-")
        exports.EXPORT_ROOT = Path(folder)
        with session.SessionLocal() as db:
            user = get_me(clerk_user_id=A, db=db)
            made = exports.create_export(clerk_user_id=A, db=db)
        with zipfile.ZipFile(exports.export_path(user.id, made.id)) as archive:
            data = json.loads(archive.read("data.json").decode("utf-8"))
        check("export is at schema_version 2", data["schema_version"] == 2)
        check("export lists the agreed sections", set(data) == {
            "schema_version", "exported_at", "profile", "projects",
            "filter_presets", "papers", "analyses", "reports"})
        check("export holds this user's saved papers",
              len(data["papers"]) == total_rows_for(session, A))
        check("exported papers carry project, status and date",
              all(set(p) == {
                  "project_id", "title", "authors", "year", "venue", "type",
                  "language", "fields", "abstract", "doi", "arxiv_id",
                  "citation_count", "citation_source", "open_access",
                  "pdf_url", "url", "kinds", "field_tags", "sources",
                  "status", "saved_at", "id", "pdf", "summaries"} for p in data["papers"])
              and all(p["status"] == "metadata_only" for p in data["papers"]))
        check("no other user's papers are exported",
              all(p["project_id"] != str(theirs.id) for p in data["papers"]))

        # ---- account deletion
        before = total_rows()
        with session.SessionLocal() as db:
            deletion.purge_records(db, A)
        check("account deletion removes that user's saved papers",
              total_rows() == 0 and before > 0)
        code, _ = save(theirs.id, body("Their Paper"), user=B)
        check("the other user can still save", code == 201)

        check("routes exist", {"get", "post"}.issubset(
            set(app.openapi()["paths"]
                .get("/api/v1/projects/{project_id}/papers", {})))
              and "delete" in app.openapi()["paths"].get(
                  "/api/v1/projects/{project_id}/papers/{paper_id}", {}))
    finally:
        fake_vectors.delete_user = real_delete_user
        fake_cache.reachable = real_reachable
        fake_cache.delete_user_keys = real_delete_keys
        settings.openalex_api_key, settings.semantic_scholar_api_key = real_keys


def total_rows_for(session_module, clerk_user_id):
    """How many saved papers belong to one user, through their projects."""
    from sqlalchemy import func, select

    from app.db.models import Project, SavedPaper, User

    with session_module.SessionLocal() as db:
        return db.execute(
            select(func.count())
            .select_from(SavedPaper)
            .join(Project, SavedPaper.project_id == Project.id)
            .join(User, Project.user_id == User.id)
            .where(User.clerk_user_id == clerk_user_id)
        ).scalar_one()


try:
    try:
        run()
    finally:
        if "app.db.session" in sys.modules:
            sys.modules["app.db.session"].engine.dispose()
finally:
    with admin.connect() as connection:
        connection.execute(text(f'DROP DATABASE IF EXISTS "{TEMP_DB}" WITH (FORCE)'))
    with admin.connect() as connection:
        left = connection.scalar(text(
            "SELECT count(*) FROM pg_database WHERE datname = :n"), {"n": TEMP_DB})
    check("temporary database removed", left == 0)
    admin.dispose()

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
