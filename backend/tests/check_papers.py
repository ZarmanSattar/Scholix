"""One-run check for PDF upload, parsing and jobs (Module 4, part 1).

Offline and safe: a temporary database, temporary users, fake keys, a
temporary paper folder, a stand-in GROBID on loopback and a stand-in for
the cache. Nothing reaches a real GROBID, a real Redis, a real Ollama or
any academic source.

    python backend/tests/check_papers.py
"""
import asyncio
import io
import sys
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

# ------------------------------------------------------- canned parser reply

TEI = """<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0"><text><body>
<div><head n="1">Introduction</head><p>
<s coords="1,108.00,100.16,396.00,8.64">Transformers changed sequence modelling.</s>
<s coords="1,108.00,111.07,396.00,8.64">Earlier work used recurrence <ref type="bibr" target="#b1">[1]</ref> instead.</s>
</p></div>
<div><head n="2">Method</head><p>
<s coords="2,108.00,160.19,396.00,8.64;2,108.00,171.09,300.00,8.64">We train the model on a large corpus and report accuracy.</s>
</p></div>
</body></text></TEI>
"""

OTHER_TEI = TEI.replace(
    "Transformers changed sequence modelling.",
    "A different paper about graphs entirely.",
)

# Every sentence differs, so none of its passage ids can coincide with
# another paper's. That is what makes the "another paper's passage"
# check meaningful.
THIRD_TEI = """<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0"><text><body>
<div><head n="1">Overview</head><p>
<s coords="1,100.00,120.00,300.00,9.00">Wholly unrelated opening line about soil chemistry.</s>
<s coords="1,100.00,131.00,300.00,9.00">A second unrelated line concerning rainfall totals.</s>
</p></div>
<div><head n="2">Findings</head><p>
<s coords="3,100.00,140.00,300.00,9.00">A third unrelated line summarising the field trial.</s>
</p></div>
</body></text></TEI>
"""


class FakeGrobid(BaseHTTPRequestHandler):
    """Stands in for GROBID. Behaviour comes from the class attributes."""

    body: bytes = TEI.encode()
    status: int = 200
    delay: float = 0.0
    calls: list = []
    before_reply = None
    lock = threading.Lock()

    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # noqa: D102 - keep the output clean
        return

    def _send(self, status: int, payload: bytes, kind: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path.startswith("/api/isalive"):
            self._send(200, b"true", "text/plain")
            return
        self._send(404, b"no", "text/plain")

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        with FakeGrobid.lock:
            FakeGrobid.calls.append({
                "path": self.path,
                "type": self.headers.get("Content-Type", ""),
                "size": len(raw),
                "has_pdf": b"%PDF-" in raw,
                "coords": b'name="teiCoordinates"' in raw,
                "sentences": b'name="segmentSentences"' in raw,
            })

        if FakeGrobid.before_reply is not None:
            FakeGrobid.before_reply()

        if FakeGrobid.delay:
            time.sleep(FakeGrobid.delay)

        if FakeGrobid.status != 200:
            self._send(FakeGrobid.status, b"no", "text/plain")
            return

        self._send(200, FakeGrobid.body, "application/xml")


def start_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeGrobid)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


grobid_server, GROBID_URL = start_server()

# A reply shaped like the one a real paper produces: numbered headings,
# some of them nested, one heading with no numbering at all, and a
# subsection whose parent heading the parser simply did not report, which
# is what happens to "6 Results" on "Attention Is All You Need".
TREE_TEI = """<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0"><text><body>
<div><head n="1">Introduction</head><p><s>Opening line.</s></p></div>
<div><head n="3">Model Architecture</head><p><s>The stack is described.</s></p></div>
<div><head n="3.2">Attention</head><p><s>Attention is described.</s></p></div>
<div><head n="3.2.3">Applications of Attention in our Model</head><p>
<s>Three uses are listed.</s></p></div>
<div><head n="5">Training</head><p><s>The regime is given.</s></p></div>
<div><head n="5.4">Regularization</head><p><s>Dropout is applied.</s></p></div>
<div><head>Label Smoothing</head><p><s>A value is chosen.</s></p></div>
<div><head n="6">Results</head><p><s>The scores follow.</s></p></div>
<div><head n="6.2">Model Variations</head><p><s>Heads are varied.</s></p></div>
<div><head n="7">Conclusion</head><p><s>A closing line.</s></p></div>
<div><head n="iv">Appendix</head><p><s>An extra note.</s></p></div>
<div><head n="8.1">Orphaned Subsection</head><p><s>No parent was reported.</s></p></div>
</body></text></TEI>
"""

# --------------------------------------------------------------- small PDFs


def make_pdf(pages: int = 1, text: str = "A paper about transformers.") -> bytes:
    """A tiny PDF with real, extractable text and a correct xref."""
    objects: list[bytes] = []

    kids = " ".join(f"{3 + index * 2} 0 R" for index in range(pages))
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(
        f"<< /Type /Pages /Kids [{kids}] /Count {pages} >>".encode()
    )

    font_number = 3 + pages * 2
    for index in range(pages):
        # Several lines per page, so the page carries as much text as a
        # real paper and clears the extractable-text threshold.
        lines = []
        for line in range(14):
            lines.append(
                f"BT /F1 12 Tf 72 {740 - line * 16} Td "
                f"({text} Page {index + 1}, line {line + 1}, with enough "
                f"words to read.) Tj ET"
            )
        content = "\n".join(lines).encode()
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                f"/Resources << /Font << /F1 {font_number} 0 R >> >> "
                f"/Contents {4 + index * 2} 0 R >>"
            ).encode()
        )
        objects.append(
            b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n"
            + content + b"\nendstream"
        )

    objects.append(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    )

    out = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for number, payload in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + payload + b"\nendobj\n"

    start = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{start}\n%%EOF\n"
    ).encode()
    return bytes(out)


def make_blank_pdf(pages: int = 2) -> bytes:
    """A PDF with pages but no text, like a scan."""
    from pypdf import PdfWriter

    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=612, height=792)
    sink = io.BytesIO()
    writer.write(sink)
    return sink.getvalue()


def make_encrypted_pdf() -> bytes:
    from pypdf import PdfReader, PdfWriter

    writer = PdfWriter(clone_from=PdfReader(io.BytesIO(make_pdf(1))))
    writer.encrypt(user_password="secret")
    sink = io.BytesIO()
    writer.write(sink)
    return sink.getvalue()


from alembic import command
from alembic.config import Config
from pydantic import SecretStr
from sqlalchemy import create_engine, func, select, text, update
from sqlalchemy.engine import make_url

from app.core.config import settings

REAL_URL = settings.database_url
TEMP_DB = "scholix_papers_" + uuid.uuid4().hex[:12]
admin = create_engine(REAL_URL, isolation_level="AUTOCOMMIT")
with admin.connect() as connection:
    connection.execute(text(f'CREATE DATABASE "{TEMP_DB}"'))
settings.database_url = make_url(REAL_URL).set(database=TEMP_DB).render_as_string(
    hide_password=False)

PAPER_FOLDER = tempfile.mkdtemp(prefix="scholix-papers-")
settings.paper_root = Path(PAPER_FOLDER)
settings.grobid_url = GROBID_URL
settings.openalex_api_key = SecretStr("")
settings.semantic_scholar_api_key = SecretStr("")

results = []
restore_after = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


def run():
    command.upgrade(Config(str(BACKEND / "alembic.ini")), "head")

    from fastapi import HTTPException, Response, UploadFile

    from app.api import deletion, exports
    from app.api import jobs as jobs_api
    from app.api import saved_papers as papers_api
    from app.api import summarizer as summarizer_api
    from app.api.me import get_me
    from app.api.projects import ProjectCreate, create_project
    from app.db import session
    from app.db.models import Job, PaperFile, Passage, SavedPaper
    from app.main import app
    from app.papers import grobid, jobs as queue, passages, pdfcheck, storage
    from app.papers import summary_keys

    if session.engine.url.database != TEMP_DB:
        raise SystemExit("Stopped: the temporary database is not in use.")

    # --- stand in for the cache, so no real Redis is contacted
    redis_keys: dict = {}
    redis_up = {"ok": True}

    def fake_reachable():
        return bool(redis_up["ok"])

    def fake_delete_user_keys(user_id):
        if not redis_up["ok"]:
            raise RuntimeError("cache unavailable")
        removed = [k for k in redis_keys if k.startswith(f"summary:{user_id}:")]
        for key in removed:
            del redis_keys[key]
        return len(removed)

    real_reachable = summary_keys.reachable
    real_delete_keys = summary_keys.delete_user_keys
    summary_keys.reachable = fake_reachable
    summary_keys.delete_user_keys = fake_delete_user_keys
    deletion.summary_keys.reachable = fake_reachable
    deletion.summary_keys.delete_user_keys = fake_delete_user_keys
    restore_after.append(
        lambda: setattr(summary_keys, "reachable", real_reachable)
    )
    restore_after.append(
        lambda: setattr(summary_keys, "delete_user_keys", real_delete_keys)
    )

    # The vector store is stood in for as well. Account deletion clears a
    # user's vectors first, and that must not need a real Qdrant.
    from app.ai import vectors as fake_vectors

    cleared_vectors = []
    real_delete_user = fake_vectors.delete_user
    fake_vectors.delete_user = lambda user_id: cleared_vectors.append(
        str(user_id)
    )
    restore_after.append(
        lambda: setattr(fake_vectors, "delete_user", real_delete_user)
    )

    # Export archives go somewhere temporary too.
    export_folder = tempfile.mkdtemp(prefix="scholix-papers-exports-")
    real_export_root = exports.EXPORT_ROOT
    exports.EXPORT_ROOT = Path(export_folder)
    restore_after.append(
        lambda: setattr(exports, "EXPORT_ROOT", real_export_root)
    )

    # The status check below names the provider, so the provider has to be
    # the one this suite expects rather than whatever the environment is
    # set to at the moment.
    real_summary_provider = settings.summary_provider
    settings.summary_provider = "local"
    restore_after.append(
        lambda: setattr(settings, "summary_provider", real_summary_provider)
    )

    A, B = "test_papers_a", "test_papers_b"

    def with_db(function, **kwargs):
        with session.SessionLocal() as db:
            return function(db=db, **kwargs)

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

    def make_project(user, name):
        return with_db(create_project, clerk_user_id=user,
                       payload=ProjectCreate(name=name))

    def save_paper(project_id, title, user=A, abstract=None):
        return with_db(
            papers_api.save_paper, clerk_user_id=user, project_id=project_id,
            response=Response(status_code=201),
            payload=papers_api.PaperIn(
                title=title, abstract=abstract,
                sources=[{"source": "arxiv", "source_id": title}]))

    def upload(project_id, paper_id, data, user=A):
        """Call the upload route the way the framework would."""
        response = Response(status_code=202)
        upload_file = UploadFile(
            file=io.BytesIO(data), filename="whatever-the-browser-said.pdf"
        )
        with session.SessionLocal() as db:
            reply = asyncio.run(papers_api.upload_pdf(
                project_id=project_id, paper_id=paper_id, response=response,
                file=upload_file, clerk_user_id=user, db=db))
        return response.status_code, reply

    def read_paper(paper_id):
        with session.SessionLocal() as db:
            return db.get(SavedPaper, paper_id)

    def paper_status(paper_id):
        row = read_paper(paper_id)
        return None if row is None else row.status

    def job_row(job_id):
        with session.SessionLocal() as db:
            return db.get(Job, job_id)

    def passage_count(paper_id, superseded=None):
        with session.SessionLocal() as db:
            statement = select(func.count()).select_from(Passage).where(
                Passage.paper_id == paper_id)
            if superseded is not None:
                statement = statement.where(
                    Passage.superseded.is_(superseded))
            return db.execute(statement).scalar_one()

    def listing(project_id, user=A):
        return with_db(papers_api.list_saved_papers, clerk_user_id=user,
                       project_id=project_id)

    try:
        with_db(get_me, clerk_user_id=A)
        with_db(get_me, clerk_user_id=B)
        mine = make_project(A, "Mine")
        theirs = make_project(B, "Theirs")

        good = make_pdf(2)
        paper = save_paper(mine.id, "Attention Is All You Need")

        # ---- the PDF rules, through the endpoint
        def refusal(data):
            try:
                upload(mine.id, paper.id, data)
            except HTTPException as error:
                return error.status_code, error.detail.get("reason")
            return None, None

        check("a file that is not a PDF is refused",
              refusal(b"this is not a pdf at all")
              == (400, pdfcheck.NOT_A_PDF))
        check("a PDF with no text is refused",
              refusal(make_blank_pdf(2)) == (400, pdfcheck.NO_TEXT))
        check("a password protected PDF is refused",
              refusal(make_encrypted_pdf()) == (400, pdfcheck.ENCRYPTED))
        check("a PDF with too many pages is refused",
              refusal(make_pdf(101)) == (400, pdfcheck.TOO_MANY_PAGES))

        real_mb = settings.max_pdf_mb
        settings.max_pdf_mb = 1
        check("a PDF over the size limit is refused",
              refusal(b"%PDF-1.4\n" + b"%" * (2 * 1024 * 1024))
              == (400, pdfcheck.TOO_LARGE))
        settings.max_pdf_mb = real_mb
        check("the real limits are 50 MB and 100 pages",
              settings.max_pdf_mb == 50 and settings.max_pdf_pages == 100)
        check("every refusal carries a plain sentence",
              all(bool(pdfcheck.MESSAGES[code]) for code in (
                  pdfcheck.NOT_A_PDF, pdfcheck.NO_TEXT, pdfcheck.ENCRYPTED,
                  pdfcheck.TOO_MANY_PAGES, pdfcheck.TOO_LARGE,
                  pdfcheck.UNREADABLE)))
        check("nothing was stored by a refused upload",
              storage.read_pdf(
                  read_paper(paper.id).project_id and
                  with_db(get_me, clerk_user_id=A).id,
                  mine.id, paper.id) is None)

        # ---- a good upload
        FakeGrobid.calls.clear()
        code, accepted = upload(mine.id, paper.id, good)
        check("a good PDF is accepted with 202",
              code == 202 and accepted.job_id is not None
              and accepted.pages == 2)
        check("the paper is pending, not ready",
              accepted.status == "pending"
              and paper_status(paper.id) == "pending")
        check("the job is visible at once as queued",
              job_row(accepted.job_id).state == "queued")
        check("the file is on disk under the paper's own id",
              storage.paper_path(
                  with_db(get_me, clerk_user_id=A).id, mine.id, paper.id
              ).is_file())
        check("the browser's file name was not used",
              "whatever-the-browser-said" not in str(
                  storage.paper_path(
                      with_db(get_me, clerk_user_id=A).id, mine.id, paper.id)))

        check("a second upload is refused while a job is waiting",
              status_of(lambda: upload(mine.id, paper.id, good)) == 409)

        # ---- the job runs
        check("one job was taken and finished", queue.run_once() is True)
        finished = job_row(accepted.job_id)
        check("the job completed", finished.state == "completed"
              and finished.error_code is None
              and finished.started_at is not None
              and finished.finished_at is not None)
        check("the parser was asked properly",
              len(FakeGrobid.calls) == 1
              and FakeGrobid.calls[0]["path"].startswith(
                  "/api/processFulltextDocument")
              and FakeGrobid.calls[0]["has_pdf"]
              and FakeGrobid.calls[0]["coords"]
              and FakeGrobid.calls[0]["sentences"]
              and "multipart/form-data" in FakeGrobid.calls[0]["type"])
        check("passages were stored", passage_count(paper.id) == 3)
        check("the paper is ready only now", paper_status(paper.id) == "ready")
        check("the parser version was recorded",
              with_db(lambda db: db.execute(
                  select(PaperFile.parser_version).where(
                      PaperFile.paper_id == paper.id)).scalar_one())
              == grobid.PARSER_VERSION)

        with session.SessionLocal() as db:
            stored = passages.current(db, paper.id)
        check("a passage keeps its section, page and boxes",
              stored[0].section == "Introduction" and stored[0].page == 1
              and stored[0].coords[0]["x"] == 108.0
              and len(stored[2].coords) == 2 and stored[2].page == 2)
        check("an inline reference stays in the sentence",
              "[1]" in stored[1].text)

        # ---- the numbered heading hierarchy, read without the database
        check("the parser version was bumped for section paths",
              grobid.PARSER_VERSION == "grobid-0.8.0-s2")

        tree = grobid.read_tei(TREE_TEI.encode())
        named = [section.name for section in tree]
        check("a numbered subsection keeps the headings above it",
              named[1] == "Model Architecture"
              and named[2] == "Model Architecture > Attention"
              and named[3] == ("Model Architecture > Attention > "
                               "Applications of Attention in our Model"))
        check("a path uses the nearest earlier heading that is its parent",
              named[5] == "Training > Regularization"
              and named[8] == "Results > Model Variations")
        check("a top-level heading is left on its own",
              named[0] == "Introduction" and named[4] == "Training"
              and named[7] == "Results" and named[9] == "Conclusion")
        check("an unnumbered heading is left exactly as it reads",
              named[6] == "Label Smoothing" and named[10] == "Appendix")
        check("a heading whose parent was never reported is not given one",
              named[11] == "Orphaned Subsection")
        check("an unnumbered heading does not break the chain around it",
              grobid.read_tei(TREE_TEI.encode())[8].name
              == "Results > Model Variations")
        check("the two sides of a flat paper are unchanged",
              [section.name for section in grobid.read_tei(TEI.encode())]
              == ["Introduction", "Method"])

        check("only a dotted run of digits counts as numbering",
              grobid.heading_number("6") == (6,)
              and grobid.heading_number("3.2.1") == (3, 2, 1)
              and grobid.heading_number("6.1.") == (6, 1)
              and grobid.heading_number("  4 ") == (4,)
              and grobid.heading_number("iv") is None
              and grobid.heading_number("A.1") is None
              and grobid.heading_number("") is None
              and grobid.heading_number(None) is None
              and grobid.heading_number("1.2.3.4.5.6.7.8.9") is None)

        deep = """<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0"><text><body>
<div><head n="1">{a}</head><p><s>One.</s></p></div>
<div><head n="1.1">{b}</head><p><s>Two.</s></p></div>
<div><head n="1.1.1">{c}</head><p><s>Three.</s></p></div>
</body></text></TEI>
""".format(a="A" * 100, b="B" * 100, c="C" * 100)
        cut = grobid.read_tei(deep.encode())[2].name
        check("a path too long for the column is cut, keeping the leaf",
              len(cut) <= grobid.MAX_SECTION_CHARS
              and cut.startswith("A" * 100)
              and cut.endswith("C" * 100)
              and "B" * 100 not in cut)

        # ---- same hash again
        code, again = upload(mine.id, paper.id, good)
        check("the same file again changes nothing",
              code == 200 and again.job_id == accepted.job_id)
        check("no second file row and no second parse",
              with_db(lambda db: db.execute(
                  select(func.count()).select_from(PaperFile).where(
                      PaperFile.paper_id == paper.id)).scalar_one()) == 1
              and passage_count(paper.id) == 3
              and paper_status(paper.id) == "ready")

        # ---- a different file supersedes, keeping the old rows
        FakeGrobid.body = OTHER_TEI.encode()
        code, replaced = upload(mine.id, paper.id, make_pdf(2, "Another text"))
        check("a different file is accepted again", code == 202)
        queue.run_once()
        check("older passages are kept but marked superseded",
              passage_count(paper.id) == 4
              and passage_count(paper.id, superseded=True) == 1
              and passage_count(paper.id, superseded=False) == 3)
        check("the paper is ready again", paper_status(paper.id) == "ready")
        FakeGrobid.body = TEI.encode()

        # ---- the passage endpoint
        with session.SessionLocal() as db:
            live = passages.current(db, paper.id)
        opened = with_db(papers_api.read_passage, clerk_user_id=A,
                         project_id=mine.id, paper_id=paper.id,
                         passage_id=live[0].passage_id)
        check("a passage can be opened",
              opened.text == live[0].text and opened.page == live[0].page
              and opened.section == live[0].section and opened.coords)

        other_paper = save_paper(mine.id, "A Second Paper")
        # Different text throughout, so no passage id can be shared.
        FakeGrobid.body = THIRD_TEI.encode()
        _, second = upload(mine.id, other_paper.id, make_pdf(1, "Second"))
        queue.run_once()
        FakeGrobid.body = TEI.encode()
        with session.SessionLocal() as db:
            foreign = passages.current(db, other_paper.id)
        check("a passage of another paper is not found",
              status_of(lambda: with_db(
                  papers_api.read_passage, clerk_user_id=A,
                  project_id=mine.id, paper_id=paper.id,
                  passage_id=foreign[0].passage_id)) == 404)
        check("an unknown passage is not found",
              status_of(lambda: with_db(
                  papers_api.read_passage, clerk_user_id=A,
                  project_id=mine.id, paper_id=paper.id,
                  passage_id="p9999-deadbeef")) == 404)

        # ---- download
        sent = with_db(papers_api.download_pdf, clerk_user_id=A,
                       project_id=mine.id, paper_id=paper.id)
        check("the owner can download their PDF",
              sent.media_type == "application/pdf"
              and sent.body.startswith(b"%PDF-"))
        bare = save_paper(mine.id, "No File Here")
        check("a paper with no PDF reports none",
              status_of(lambda: with_db(
                  papers_api.download_pdf, clerk_user_id=A,
                  project_id=mine.id, paper_id=bare.id)) == 404)

        # ---- ownership, all with the same wording
        check("another reader's project is not found",
              status_of(lambda: upload(theirs.id, paper.id, good)) == 404
              and detail_of(lambda: with_db(
                  papers_api.download_pdf, clerk_user_id=A,
                  project_id=theirs.id, paper_id=paper.id))
              == papers_api.PROJECT_NOT_FOUND)
        check("another reader cannot reach the paper",
              status_of(lambda: with_db(
                  papers_api.download_pdf, clerk_user_id=B,
                  project_id=mine.id, paper_id=paper.id)) == 404)
        check("an unknown paper is not found",
              detail_of(lambda: with_db(
                  papers_api.download_pdf, clerk_user_id=A,
                  project_id=mine.id, paper_id=uuid.uuid4()))
              == papers_api.PAPER_NOT_FOUND)
        check("another reader's job is not found",
              status_of(lambda: with_db(
                  jobs_api.read_job, clerk_user_id=B,
                  job_id=accepted.job_id)) == 404
              and detail_of(lambda: with_db(
                  jobs_api.read_job, clerk_user_id=B,
                  job_id=accepted.job_id)) == jobs_api.JOB_NOT_FOUND)
        check("an unknown job is not found",
              status_of(lambda: with_db(
                  jobs_api.read_job, clerk_user_id=A,
                  job_id=uuid.uuid4())) == 404)

        # ---- cancel
        cancel_paper = save_paper(mine.id, "To Be Cancelled")
        _, pending = upload(mine.id, cancel_paper.id, make_pdf(1, "Cancel me"))
        stopped = with_db(jobs_api.cancel_job, clerk_user_id=A,
                          job_id=pending.job_id)
        check("a queued job can be cancelled", stopped.state == "cancelled")
        check("a cancelled job is not picked up",
              queue.run_once() is False)
        check("cancelling a finished job is refused",
              status_of(lambda: with_db(
                  jobs_api.cancel_job, clerk_user_id=A,
                  job_id=pending.job_id)) == 409)

        with session.SessionLocal() as db:
            budget = queue.Budget(pending.job_id, 60.0)
            stops = False
            try:
                budget.check(db)
            except queue.Cancelled:
                stops = True
        check("a running job stops at its next safe point", stops)

        # ---- retry
        retried = with_db(jobs_api.retry_job, clerk_user_id=A,
                          job_id=pending.job_id)
        check("a retry queues the same job again",
              retried.state == "queued" and retried.id == pending.job_id
              and retried.error_code is None)
        check("a retry puts the paper back to pending",
              paper_status(cancel_paper.id) == "pending")
        queue.run_once()
        check("the retry completed",
              job_row(pending.job_id).state == "completed"
              and paper_status(cancel_paper.id) == "ready")
        check("a retry made no second set of results",
              passage_count(cancel_paper.id) == 3)
        check("a completed job cannot be retried",
              status_of(lambda: with_db(
                  jobs_api.retry_job, clerk_user_id=A,
                  job_id=pending.job_id)) == 409)

        # ---- restart recovery
        stuck_paper = save_paper(mine.id, "Interrupted Paper")
        _, stuck = upload(mine.id, stuck_paper.id, make_pdf(1, "Stuck"))
        with session.SessionLocal() as db:
            db.get(Job, stuck.job_id).state = "running"
            db.commit()
        with session.SessionLocal() as db:
            recovered = queue.recover_running(db)
        row = job_row(stuck.job_id)
        check("a job left running becomes a retryable failure",
              recovered == 1 and row.state == "failed"
              and row.error_code == queue.INTERRUPTED
              and row.retryable is True)
        with_db(jobs_api.retry_job, clerk_user_id=A, job_id=stuck.job_id)
        queue.run_once()
        check("it can then be retried",
              job_row(stuck.job_id).state == "completed")

        # ---- the time limit
        limit_paper = save_paper(mine.id, "Slow Paper")
        _, slow = upload(mine.id, limit_paper.id, make_pdf(1, "Slow"))
        # A parser that reliably takes longer than the allowance. The
        # request itself still succeeds, so the time limit is what ends
        # the job rather than a race with the first safe point.
        real_short = queue.SHORT_LIMIT_SECONDS
        queue.SHORT_LIMIT_SECONDS = 0.2
        FakeGrobid.delay = 0.6
        queue.run_once()
        FakeGrobid.delay = 0.0
        queue.SHORT_LIMIT_SECONDS = real_short
        timed = job_row(slow.job_id)
        check("going over the time limit fails the job",
              timed.state == "failed" and timed.error_code == queue.TIME_LIMIT
              and timed.retryable is True)
        check("the PDF is kept after a time limit",
              storage.read_pdf(with_db(get_me, clerk_user_id=A).id,
                               mine.id, limit_paper.id) is not None)
        check("the time limits are ten and thirty minutes",
              queue.time_limit_seconds(30) == 600.0
              and queue.time_limit_seconds(31) == 1800.0
              and queue.time_limit_seconds(100) == 1800.0)

        # ---- the parser is not there
        down_paper = save_paper(mine.id, "Unparsed Paper")
        _, down = upload(mine.id, down_paper.id, make_pdf(1, "No parser"))
        was = settings.grobid_url
        settings.grobid_url = "http://127.0.0.1:1"
        queue.run_once()
        settings.grobid_url = was
        failed = job_row(down.job_id)
        check("an unreachable parser is a retryable failure",
              failed.state == "failed"
              and failed.error_code == grobid.PARSER_UNAVAILABLE
              and failed.retryable is True)
        check("the paper is marked failed, and its PDF is kept",
              paper_status(down_paper.id) == "failed"
              and storage.read_pdf(with_db(get_me, clerk_user_id=A).id,
                                   mine.id, down_paper.id) is not None)
        check("the failure says nothing about an address",
              "127.0.0.1" not in (failed.error_message or "")
              and "http" not in (failed.error_message or ""))
        check("a non-loopback parser is refused as unavailable",
              _parser_refuses_remote(settings, queue, grobid, mine, A))

        # ---- a reply with no main text, and one that makes no sense
        no_text = ("No main text was found in this PDF. It may be a scan or "
                   "only images. Try another copy, such as the arXiv or "
                   "publisher PDF.")
        unreadable = ("The PDF parser's reply could not be understood. Try "
                      "another copy of this PDF.")

        def tei_error(inside):
            try:
                grobid.read_tei(
                    ('<TEI xmlns="http://www.tei-c.org/ns/1.0">' + inside)
                    .encode())
            except grobid.ParserError as error:
                return error.code, error.retryable, error.message
            return None

        check("TEI with a body but no paragraphs has no main text",
              tei_error('<text><body><div><head n="1">Title</head></div>'
                        '</body></text></TEI>')
              == ("parser_no_text", False, no_text))
        check("malformed XML is still unreadable",
              tei_error("<text><body>")
              == ("parser_unreadable", False, unreadable))
        check("TEI without a body is still unreadable",
              tei_error("<text></text></TEI>")
              == ("parser_unreadable", False, unreadable))

        empty_paper = save_paper(mine.id, "Nothing To Read")
        _, empty = upload(mine.id, empty_paper.id, make_pdf(1, "No passages"))
        real_parse = grobid.parse_pdf
        grobid.parse_pdf = lambda data, timeout=None: [
            grobid.Section(name="1 Title", sentences=[
                grobid.Sentence(text="  ", page=None)])]
        try:
            queue.run_once()
        finally:
            grobid.parse_pdf = real_parse
        row = job_row(empty.job_id)
        check("a parse that builds no passages fails with no main text",
              row.state == "failed" and row.error_code == "parser_no_text"
              and row.error_message == no_text and row.retryable is False
              and paper_status(empty_paper.id) == "failed")

        # ---- an unknown kind of work
        # On a paper of its own, so it does not become another paper's
        # latest job state. The summarize handler is lifted out of the
        # registry for this one job and put straight back, so what is
        # tested is the registry's own fallback for a kind it does not
        # know, whatever handlers happen to be registered.
        unknown_paper = save_paper(mine.id, "Not Supported Yet")
        with session.SessionLocal() as db:
            unknown = queue.enqueue(
                db, with_db(get_me, clerk_user_id=A).id, mine.id,
                unknown_paper.id, "summarize", level="tldr")
        lifted = queue.HANDLERS.pop("summarize", None)
        try:
            queue.run_once()
        finally:
            if lifted is not None:
                queue.HANDLERS["summarize"] = lifted
        row = job_row(unknown.id)
        check("an unknown kind of work fails cleanly",
              row.state == "failed"
              and row.error_code == queue.NOT_SUPPORTED
              and row.retryable is False)

        # ---- the worker thread
        thread_paper = save_paper(mine.id, "Worker Paper")
        _, by_worker = upload(mine.id, thread_paper.id, make_pdf(1, "Worker"))
        check("a queued job is visible within a second",
              job_row(by_worker.job_id).state == "queued")
        queue.start_worker()
        try:
            waited = 0.0
            while waited < 15.0:
                if job_row(by_worker.job_id).state in (
                    "completed", "failed", "cancelled"
                ):
                    break
                time.sleep(0.2)
                waited += 0.2
        finally:
            queue.stop_worker()
        check("the worker thread runs a job and can be stopped",
              job_row(by_worker.job_id).state == "completed"
              and paper_status(thread_paper.id) == "ready")

        # ---- the saved paper reply
        rows = listing(mine.id)
        by_id = {row.id: row for row in rows}
        shown = by_id[paper.id]
        check("the existing saved-paper fields are all still there",
              all(hasattr(shown, name) for name in (
                  "id", "project_id", "title", "authors", "year", "venue",
                  "type", "language", "fields", "abstract", "doi",
                  "arxiv_id", "citation_count", "citation_source",
                  "open_access", "pdf_url", "url", "kinds", "field_tags",
                  "sources", "status", "created_at")))
        check("the reply now also says what is attached",
              shown.has_pdf is True and shown.pages == 2
              and shown.latest_job_state == "completed")
        check("a paper with no PDF says so",
              by_id[bare.id].has_pdf is False
              and by_id[bare.id].pages is None
              and by_id[bare.id].latest_job_state is None)

        # ---- the status endpoint
        state = with_db(summarizer_api.read_status, clerk_user_id=A)
        check("status names the provider and model",
              state.provider == "local" and state.model == settings.qwen_model)
        check("status says the parser is reachable",
              state.parser_reachable is True
              and state.cache_reachable is True)
        redis_up["ok"] = False
        state = with_db(summarizer_api.read_status, clerk_user_id=A)
        check("status survives a cache that is down",
              state.cache_reachable is False
              and state.parser_reachable is True)
        redis_up["ok"] = True
        body = state.model_dump()
        check("status carries nothing sensitive",
              set(body) == {"provider", "model", "parser_reachable",
                            "cache_reachable"}
              and not any(
                  isinstance(value, str) and ("http" in value or "://" in value)
                  for value in body.values()))

        # ---- summary status on each Library row
        from datetime import datetime, timedelta, timezone

        from app.api import summaries as summaries_api
        from app.db.models import Summary
        from app.summarize import prompts as prompts_mod
        from app.summarize import provider as provider_mod
        from app.summarize import states as states_mod
        from app.summarize import summarizer as summarizer_mod

        def row_of(paper_id):
            return next(
                entry for entry in listing(mine.id) if entry.id == paper_id)

        def chips(paper_id):
            return [(s.level, s.current) for s in row_of(paper_id).summaries]

        def summaries_of(paper_id):
            return [
                (entry.level, entry.current, entry.outdated,
                 entry.summary_text)
                for entry in with_db(
                    summaries_api.list_summaries, clerk_user_id=A,
                    project_id=mine.id, paper_id=paper_id)
            ]

        base_time = datetime(2026, 1, 1, tzinfo=timezone.utc)

        def add_summary(paper_id, level, minutes, **changes):
            with session.SessionLocal() as db:
                now = summarizer_mod.current_identity(
                    db, db.get(SavedPaper, paper_id))
                both = provider_mod.provider_model()
                name, _, model = both.partition(":")
                values = dict(
                    paper_id=paper_id, level=level, mode=now.mode,
                    summary_text=f"{level} at {minutes}",
                    provider=name, model=model, provider_model=both,
                    prompt_version=prompts_mod.PROMPT_VERSION,
                    parser_version=now.parser_version,
                    paper_hash=now.paper_hash,
                    created_at=base_time + timedelta(minutes=minutes))
                values.update(changes)
                db.add(Summary(**values))
                db.commit()

        check("list_summaries uses the shared out of date logic",
              summaries_api._outdated is states_mod.outdated)

        bare = save_paper(mine.id, "No Summaries Yet",
                          abstract="Nothing has been summarized.")
        check("a saved paper's reply carries no summary states",
              papers_api.SavedPaperOut.model_validate(bare).summaries == [])
        check("a paper with no summaries lists an empty list",
              row_of(bare.id).summaries == [])

        FakeGrobid.body = TEI.encode()
        FakeGrobid.status = 200
        FakeGrobid.delay = 0.0
        FakeGrobid.before_reply = None
        stated = save_paper(mine.id, "Summary State Paper")
        upload(mine.id, stated.id, make_pdf(1, "Summary state"))
        queue.run_once()
        check("the summary state paper is parsed",
              paper_status(stated.id) == "ready")

        # Written out of level order on purpose.
        add_summary(stated.id, "structured", 1)
        add_summary(stated.id, "overview", 2)
        add_summary(stated.id, "tldr", 3)
        # A newer row that is out of date does not replace a current one.
        add_summary(stated.id, "tldr", 10, prompt_version="sum-old")

        check("current summaries list as current, in level order",
              chips(stated.id) == [("tldr", True), ("overview", True),
                                   ("structured", True)])
        check("list_summaries picks the same rows as before",
              summaries_of(stated.id) == [
                  ("tldr", True, [], "tldr at 3"),
                  ("overview", True, [], "overview at 2"),
                  ("structured", True, [], "structured at 1")])
        check("the row and list_summaries agree",
              [(level, current) for level, current, _, _
               in summaries_of(stated.id)] == chips(stated.id))
        check("a paper with summaries does not affect one without",
              row_of(bare.id).summaries == [])

        real_prompt_version = prompts_mod.PROMPT_VERSION
        prompts_mod.PROMPT_VERSION = "sum-next"
        try:
            check("a new prompt version lists every summary out of date",
                  chips(stated.id) == [("tldr", False), ("overview", False),
                                       ("structured", False)])
            check("list_summaries still says why after a prompt change",
                  summaries_of(stated.id) == [
                      ("tldr", False, ["prompt"], "tldr at 10"),
                      ("overview", False, ["prompt"], "overview at 2"),
                      ("structured", False, ["prompt"], "structured at 1")])
        finally:
            prompts_mod.PROMPT_VERSION = real_prompt_version
        check("restoring the prompt version makes them current again",
              chips(stated.id) == [("tldr", True), ("overview", True),
                                   ("structured", True)])

        with session.SessionLocal() as db:
            db.execute(
                update(PaperFile)
                .where(PaperFile.paper_id == stated.id)
                .values(paper_hash="0" * 64))
            db.commit()
        check("a new PDF hash lists every summary out of date",
              chips(stated.id) == [("tldr", False), ("overview", False),
                                   ("structured", False)])
        check("list_summaries still says why after a PDF change",
              summaries_of(stated.id) == [
                  ("tldr", False, ["paper", "prompt"], "tldr at 10"),
                  ("overview", False, ["paper"], "overview at 2"),
                  ("structured", False, ["paper"], "structured at 1")])

        # ---- removing a paper takes its file
        owner_id = with_db(get_me, clerk_user_id=A).id
        doomed = save_paper(mine.id, "Doomed Paper")
        upload(mine.id, doomed.id, make_pdf(1, "Doomed"))
        queue.run_once()
        path = storage.paper_path(owner_id, mine.id, doomed.id)
        check("its file exists before removal", path.is_file())
        with_db(papers_api.remove_saved_paper, clerk_user_id=A,
                project_id=mine.id, paper_id=doomed.id)
        check("removing a paper deletes its PDF and its rows",
              not path.is_file() and read_paper(doomed.id) is None
              and passage_count(doomed.id) == 0)

        # ---- the export is unchanged by this step
        with session.SessionLocal() as db:
            made = exports.create_export(clerk_user_id=A, db=db)
        import json
        import zipfile
        with zipfile.ZipFile(exports.export_path(owner_id, made.id)) as archive:
            data = json.loads(archive.read("data.json").decode("utf-8"))
        check("the export still has its agreed sections", set(data) == {
            "schema_version", "exported_at", "profile", "projects",
            "filter_presets", "papers", "analyses", "reports"})
        check("the export carries the agreed paper fields",
              all(set(entry) == {
                  "project_id", "title", "authors", "year", "venue", "type",
                  "language", "fields", "abstract", "doi", "arxiv_id",
                  "citation_count", "citation_source", "open_access",
                  "pdf_url", "url", "kinds", "field_tags", "sources",
                  "status", "saved_at", "id", "pdf", "summaries"} for entry in data["papers"]))

        # ---- account deletion
        redis_keys[f"summary:{owner_id}:x:y"] = "one"
        redis_keys[f"summary:{owner_id}:a:b"] = "two"
        other_owner = with_db(get_me, clerk_user_id=B).id
        redis_keys[f"summary:{other_owner}:keep"] = "theirs"
        folder = storage.user_folder(owner_id)
        check("their folder exists before deletion", folder.exists())

        redis_up["ok"] = False
        with session.SessionLocal() as db:
            broke = deletion.delete_account(
                payload=deletion.DeleteConfirmation(confirm="DELETE"),
                clerk_user_id=A, db=db).model_dump()
        check("a cache that is down fails the records step for retry",
              broke["steps"]["records"] == "failed"
              and read_paper(paper.id) is not None)
        redis_up["ok"] = True

        real_clerk = deletion.delete_clerk_user
        deletion.delete_clerk_user = lambda clerk_user_id: None
        try:
            with session.SessionLocal() as db:
                done = deletion.delete_account(
                    payload=deletion.DeleteConfirmation(confirm="DELETE"),
                    clerk_user_id=A, db=db).model_dump()
        finally:
            deletion.delete_clerk_user = real_clerk

        check("deletion then completes", done["state"] == "complete")
        check("their uploaded papers are gone from disk",
              not folder.exists())
        check("their rows are gone",
              read_paper(paper.id) is None
              and with_db(lambda db: db.execute(
                  select(func.count()).select_from(Passage)).scalar_one()) == 0)
        check("their summary cache keys are gone",
              not any(key.startswith(f"summary:{owner_id}:")
                      for key in redis_keys))
        check("the other reader's cache keys are kept",
              f"summary:{other_owner}:keep" in redis_keys)

        # ---- routes
        paths = app.openapi()["paths"]
        check("the new routes exist",
              "post" in paths.get(
                  "/api/v1/projects/{project_id}/papers/{paper_id}/pdf", {})
              and "get" in paths.get(
                  "/api/v1/projects/{project_id}/papers/{paper_id}/pdf", {})
              and "get" in paths.get(
                  "/api/v1/projects/{project_id}/papers/{paper_id}"
                  "/passages/{passage_id}", {})
              and "get" in paths.get("/api/v1/jobs/{job_id}", {})
              and "post" in paths.get("/api/v1/jobs/{job_id}/cancel", {})
              and "post" in paths.get("/api/v1/jobs/{job_id}/retry", {})
              and "get" in paths.get("/api/v1/summarizer/status", {}))
    finally:
        for undo in restore_after:
            undo()


def _parser_refuses_remote(settings_obj, queue_mod, grobid_mod, project, user):
    """A parser somewhere other than this computer is never contacted."""
    was = settings_obj.grobid_url
    settings_obj.grobid_url = "http://example.org:8070"
    try:
        grobid_mod.parse_pdf(b"%PDF-1.4 fake")
    except grobid_mod.ParserError as error:
        return (
            error.code == grobid_mod.PARSER_UNAVAILABLE and error.retryable
        )
    except Exception:
        return False
    finally:
        settings_obj.grobid_url = was
    return False


try:
    try:
        run()
    finally:
        if "app.db.session" in sys.modules:
            sys.modules["app.db.session"].engine.dispose()
        grobid_server.shutdown()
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
