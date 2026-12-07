"""One-run check for discovery (FR-1.1, FR-1.2, FR-1.4, FR-1.5).

Normal run: offline and safe. A fake Ollama and a fake Qdrant are started
on loopback, the academic sources are faked, a temporary database is used
and the keys are emptied. Nothing reaches the real model service, the real
vector store or any academic source.

    python backend/tests/check_discovery.py

Live run: uses the real local Ollama and Qdrant on this computer, with no
academic source at all. It prints decomposition time for three new
queries and embedding time for six texts, then removes its own points.

    python backend/tests/check_discovery.py --live
"""
import hashlib
import json
import math
import re
import sys
import threading
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

ALL = ["semantic_scholar", "openalex", "arxiv", "crossref"]
HOSTS = {
    "api.semanticscholar.org": "semantic_scholar",
    "api.openalex.org": "openalex",
    "export.arxiv.org": "arxiv",
    "api.crossref.org": "crossref",
}

VECTOR_SIZE = 1024


def bag_vector(text: str) -> list[float]:
    """A unit vector from the words in the text.

    Cosine similarity between two of these follows how many words they
    share, so a fake ranking is predictable without a real model.
    """
    values = [0.0] * VECTOR_SIZE
    for word in re.findall(r"[a-z0-9]+", text.lower()):
        slot = int(hashlib.sha256(word.encode()).hexdigest(), 16) % VECTOR_SIZE
        values[slot] += 1.0
    length = math.sqrt(sum(value * value for value in values)) or 1.0
    return [value / length for value in values]


# ------------------------------------------------------------------- live


def live():
    from pydantic import SecretStr

    from app.core.config import settings

    settings.openalex_api_key = SecretStr("")
    settings.semantic_scholar_api_key = SecretStr("")

    from app.ai import decompose, ollama, ranking, vectors
    from app.ai.net import LocalOnlyError, ServiceUnavailable

    print("Live discovery check: local Ollama and Qdrant only.")
    print(f"query model: {settings.qwen_model}")
    print(f"embed model: {settings.embed_model}\n")

    budget = settings.decompose_budget_seconds
    print(f"decomposition budget: {budget:.1f}s per query")

    state, load_seconds = decompose.warm_up(settings.qwen_model)
    if state != "ready":
        print("the query model could not be loaded; stopping")
        return
    print("cold load: "
          + ("already loaded" if load_seconds is None
             else f"{load_seconds:.2f}s") + "\n")

    queries = [
        "graph neural networks for molecular property prediction",
        "privacy preserving federated learning on medical images",
        "retrieval augmented generation evaluation benchmarks",
    ]
    over = 0
    for number, phrase in enumerate(queries, 1):
        subqueries, reason, seconds = decompose.propose(
            f"live-discovery-{uuid.uuid4().hex[:8]}", phrase
        )
        verdict = "within budget" if seconds <= budget else "OVER BUDGET"
        if seconds > budget:
            over += 1
        note = f" ({reason})" if reason else ""
        print(f"query {number}: {seconds:.2f}s, "
              f"{len(subqueries)} valid subqueries, {verdict}{note}")
    print(f"\n{over} of {len(queries)} queries went over the "
          f"{budget:.1f}s budget")

    samples = [
        "Graph neural networks for molecular property prediction",
        "Federated learning with differential privacy for medical imaging",
        "Retrieval augmented generation for scientific question answering",
        "A survey of transformer architectures for long documents",
        "Contrastive pretraining of sentence embeddings",
        "Benchmarking vector databases for approximate nearest neighbour search",
    ]
    owner = f"live-discovery-{uuid.uuid4().hex[:12]}"
    try:
        taken = ranking.embed_timing(samples)
        print(f"\nembedding {len(samples)} texts: {taken:.2f}s "
              f"({taken / len(samples):.2f}s each)")
    except (ServiceUnavailable, LocalOnlyError):
        print("\nthe embedding model could not be reached")
        return

    # Store and remove a few points of our own, so the live run leaves
    # nothing behind.
    try:
        vectors.ensure_collection()
        points = []
        for text in samples:
            digest = vectors.text_hash(text)
            points.append({
                "id": vectors.point_id(owner, settings.embed_model, digest),
                "vector": [0.0] * (vectors.VECTOR_SIZE - 1) + [1.0],
                "payload": {"user_id": owner,
                            "model": settings.embed_model,
                            "text_hash": digest},
            })
        vectors.upsert(points)
        stored = len(vectors.stored_ids(owner, [p["id"] for p in points]))
        vectors.delete_user(owner)
        left = len(vectors.stored_ids(owner, [p["id"] for p in points]))
        print(f"vector store: wrote {stored} points, "
              f"{'removed all of them' if left == 0 else f'{left} left behind'}")
    except (ServiceUnavailable, LocalOnlyError):
        print("the vector store could not be reached")


if "--live" in sys.argv:
    live()
    sys.exit(0)


# ------------------------------------------------------- fake local services


class FakeOllama(BaseHTTPRequestHandler):
    """Stands in for Ollama. Behaviour is driven by the class attributes."""

    loaded: set = set()
    subqueries: list = []
    delay: float = 0.0
    status: int = 200
    bad_json: bool = False
    calls: list = []
    lock = threading.Lock()

    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # noqa: D102 - keep the test output clean
        return

    def _send(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        with FakeOllama.lock:
            FakeOllama.calls.append(("GET", self.path))
        if self.path.startswith("/api/ps"):
            self._send(200, {
                "models": [{"name": name} for name in sorted(FakeOllama.loaded)]
            })
            return
        self._send(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except ValueError:
            body = {}

        with FakeOllama.lock:
            FakeOllama.calls.append(("POST", self.path))

        if FakeOllama.delay:
            time.sleep(FakeOllama.delay)

        if FakeOllama.status != 200:
            self._send(FakeOllama.status, {"error": "refused"})
            return

        if self.path.startswith("/api/generate"):
            if body.get("options", {}).get("num_predict") == 0:
                # A warm-up call loads the model and generates nothing.
                FakeOllama.loaded.add(body.get("model", ""))
                self._send(200, {"response": ""})
                return
            answer = (
                "not json at all" if FakeOllama.bad_json
                else json.dumps({"subqueries": list(FakeOllama.subqueries)})
            )
            self._send(200, {"response": answer})
            return

        if self.path.startswith("/api/embed"):
            inputs = body.get("input") or []
            if isinstance(inputs, str):
                inputs = [inputs]
            self._send(200, {
                "embeddings": [bag_vector(text) for text in inputs]
            })
            return

        self._send(404, {"error": "not found"})


class FakeQdrant(BaseHTTPRequestHandler):
    """Stands in for Qdrant, with just enough of its REST interface."""

    points: dict = {}
    collection_exists: bool = False
    status: int = 200
    calls: list = []
    lock = threading.Lock()

    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # noqa: D102
        return

    def _send(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            return {}

    def _note(self, method):
        with FakeQdrant.lock:
            FakeQdrant.calls.append((method, urllib.parse.urlsplit(self.path).path))

    @staticmethod
    def _wanted(conditions):
        owner, ids = None, None
        for condition in conditions:
            if "key" in condition and condition.get("key") == "user_id":
                owner = condition.get("match", {}).get("value")
            if "has_id" in condition:
                ids = [str(value) for value in condition["has_id"]]
        return owner, ids

    def do_GET(self):
        self._note("GET")
        if FakeQdrant.status != 200:
            self._send(FakeQdrant.status, {"error": "refused"})
            return
        if not FakeQdrant.collection_exists:
            self._send(404, {"status": {"error": "not found"}})
            return
        self._send(200, {"result": {"status": "green"}})

    def do_PUT(self):
        self._note("PUT")
        body = self._body()
        if FakeQdrant.status != 200:
            self._send(FakeQdrant.status, {"error": "refused"})
            return

        path = urllib.parse.urlsplit(self.path).path
        if path.endswith("/index"):
            self._send(200, {"result": {}})
            return
        if path.endswith("/points"):
            for point in body.get("points") or []:
                FakeQdrant.points[str(point["id"])] = point
            self._send(200, {"result": {"status": "completed"}})
            return
        # Creating the collection.
        FakeQdrant.collection_exists = True
        self._send(200, {"result": True})

    def do_POST(self):
        self._note("POST")
        body = self._body()
        if FakeQdrant.status != 200:
            self._send(FakeQdrant.status, {"error": "refused"})
            return

        path = urllib.parse.urlsplit(self.path).path
        conditions = (body.get("filter") or {}).get("must") or []
        owner, ids = self._wanted(conditions)

        def mine(point):
            if owner is not None and point["payload"].get("user_id") != owner:
                return False
            if ids is not None and str(point["id"]) not in ids:
                return False
            return True

        chosen = [point for point in FakeQdrant.points.values() if mine(point)]

        if path.endswith("/points/scroll"):
            self._send(200, {"result": {
                "points": [{"id": point["id"]} for point in chosen]
            }})
            return

        if path.endswith("/points/query"):
            query = body.get("query") or []
            scored = []
            for point in chosen:
                score = sum(
                    left * right for left, right in zip(query, point["vector"])
                )
                scored.append({"id": point["id"], "score": score})
            scored.sort(key=lambda row: -row["score"])
            self._send(200, {"result": {
                "points": scored[: body.get("limit") or len(scored)]
            }})
            return

        if path.endswith("/points/delete"):
            for key in [
                key for key, point in FakeQdrant.points.items() if mine(point)
            ]:
                del FakeQdrant.points[key]
            self._send(200, {"result": {"status": "completed"}})
            return

        self._send(404, {"error": "not found"})


def start(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


ollama_server, OLLAMA_URL = start(FakeOllama)
qdrant_server, QDRANT_URL = start(FakeQdrant)

from alembic import command
from alembic.config import Config
from pydantic import SecretStr, ValidationError
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import make_url

from app.core.config import settings

REAL_URL = settings.database_url
TEMP_DB = "scholix_discovery_" + uuid.uuid4().hex[:12]
admin = create_engine(REAL_URL, isolation_level="AUTOCOMMIT")
with admin.connect() as connection:
    connection.execute(text(f'CREATE DATABASE "{TEMP_DB}"'))
settings.database_url = make_url(REAL_URL).set(database=TEMP_DB).render_as_string(
    hide_password=False)

# Point the application at the fakes before anything calls them.
settings.ollama_url = OLLAMA_URL
settings.qdrant_url = QDRANT_URL
settings.qwen_model = "fake-qwen"
settings.embed_model = "fake-embed"

results = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


# ------------------------------------------------------- fake source replies


def work(number, title, doi, abstract=None):
    return {
        "id": f"https://openalex.org/W{number}",
        "doi": f"https://doi.org/{doi}",
        "title": title, "display_name": title, "publication_year": 2023,
        "type": "article", "language": "en", "cited_by_count": 5,
        "ids": {"openalex": f"https://openalex.org/W{number}"},
        "open_access": {"is_oa": True},
        "best_oa_location": None,
        "primary_location": {"landing_page_url": f"https://example.org/{number}",
                             "source": {"display_name": "A Journal",
                                        "type": "journal"}},
        "primary_topic": {"field": {"display_name": "Computer Science"}},
        "authorships": [{"author": {"display_name": f"Writer {number}"}}],
        "abstract_inverted_index": (
            {word: [position] for position, word in enumerate(abstract.split())}
            if abstract else None
        ),
    }


SEMANTIC = {"total": 1, "offset": 0, "data": [
    {"paperId": "s1", "externalIds": {"DOI": "10.1/s1"},
     "url": "https://semanticscholar.org/s1",
     "title": "Graph Neural Networks For Molecules",
     "abstract": "Graph neural networks predict molecular properties.",
     "authors": [{"name": "Ada Lovelace"}], "year": 2023, "venue": "NeurIPS",
     "citationCount": 10, "isOpenAccess": True, "openAccessPdf": None,
     "publicationTypes": ["JournalArticle"],
     "fieldsOfStudy": ["Computer Science"]},
]}

OPENALEX = {"meta": {"count": 2}, "results": [
    work(1, "Federated Learning On Medical Images", "10.1/o1",
         "Federated learning protects privacy for medical images."),
    work(2, "A Paper With No Abstract", "10.1/o2"),
]}

ARXIV = ('<?xml version="1.0" encoding="UTF-8"?>'
         '<feed xmlns="http://www.w3.org/2005/Atom" '
         'xmlns:arxiv="http://arxiv.org/schemas/atom">'
         '<entry><id>http://arxiv.org/abs/2301.00001v1</id>'
         '<title>Retrieval Augmented Generation Survey</title>'
         '<published>2023-05-11T00:00:00Z</published>'
         '<summary>A survey of retrieval augmented generation.</summary>'
         '<author><name>Grace Hopper</name></author>'
         '<arxiv:primary_category term="cs.CL"/></entry></feed>')

CROSSREF = {"status": "ok", "message": {"total-results": 1, "items": [
    {"DOI": "10.2/c1", "title": ["Vector Database Benchmarks"],
     "issued": {"date-parts": [[2023]]}, "type": "journal-article",
     "URL": "https://doi.org/10.2/c1", "is-referenced-by-count": 3,
     "language": "en", "container-title": ["VLDB"],
     "author": [{"given": "Carl", "family": "Smith"}]},
]}}

GOOD = {
    "semantic_scholar": json.dumps(SEMANTIC).encode(),
    "openalex": json.dumps(OPENALEX).encode(),
    "arxiv": ARXIV.encode(),
    "crossref": json.dumps(CROSSREF).encode(),
}


def run():
    command.upgrade(Config(str(BACKEND / "alembic.ini")), "head")

    from fastapi import HTTPException, Response

    from app.ai import decompose, ranking, vectors

    # The summary cache is stood in for, so account deletion does not need
    # a real Redis. The vector store already has its own stand-in on
    # loopback, so it is left exactly as it is.
    from app.papers import summary_keys as fake_cache

    cleared_summary_keys = []
    real_reachable = fake_cache.reachable
    real_delete_keys = fake_cache.delete_user_keys
    fake_cache.reachable = lambda: True
    fake_cache.delete_user_keys = lambda user_id: cleared_summary_keys.append(
        str(user_id)
    )
    from app.ai.net import LocalOnlyError, require_local_model, require_loopback
    from app.api import ai as ai_api
    from app.api import deletion
    from app.api.me import PreferencesUpdate, get_me, update_me
    from app.api.projects import ProjectCreate, create_project
    from app.api.saved_papers import PaperIn, save_paper
    from app.api.search import SearchRequest, search_papers
    from app.db import session
    from app.db.models import SavedPaper
    from app.main import app
    from app.search import http, service

    if session.engine.url.database != TEMP_DB:
        raise SystemExit("Stopped: the temporary database is not in use.")

    settings.openalex_api_key = SecretStr("")
    settings.semantic_scholar_api_key = SecretStr("")

    source_calls = []
    source_lock = threading.Lock()

    def fake_fetch(url, headers, timeout):
        parts = urllib.parse.urlsplit(url)
        source = HOSTS.get(parts.hostname)
        with source_lock:
            source_calls.append({
                "source": source,
                "query": urllib.parse.parse_qs(parts.query),
            })
        return http.HttpResponse(200, GOOD[source], {})

    http.fetch = fake_fetch
    for name in ALL:
        service.MIN_INTERVAL_SECONDS[name] = 0.0

    A, B = "test_discovery_a", "test_discovery_b"

    def with_db(function, **kwargs):
        with session.SessionLocal() as db:
            return function(db=db, **kwargs)

    def fresh():
        service.reset_state()
        vectors.reset_state()
        source_calls.clear()
        FakeOllama.calls.clear()
        FakeQdrant.calls.clear()
        FakeOllama.loaded = {"fake-qwen"}
        FakeOllama.delay = 0.0
        FakeOllama.status = 200
        FakeOllama.bad_json = False
        FakeOllama.subqueries = []

    def search(query, user=A, decompose_it=False, **extra):
        body = {"query": query, "decompose": decompose_it}
        body.update(extra)
        return with_db(search_papers, payload=SearchRequest(**body),
                       clerk_user_id=user).model_dump()

    def sent_texts(source):
        keys = {"openalex": "search", "crossref": "query.bibliographic",
                "semantic_scholar": "query", "arxiv": "search_query"}
        return [call["query"].get(keys[source], [""])[0]
                for call in source_calls if call["source"] == source]

    def status_of(call):
        try:
            call()
        except HTTPException as error:
            return error.status_code
        return None

    def rank(query, papers, user=A):
        return with_db(ai_api.rank_results, clerk_user_id=user,
                       payload=ai_api.RankRequest(query=query, papers=papers))

    def rank_until_ready(query, papers, user=A, rounds=200):
        seen = []
        for _ in range(rounds):
            reply = rank(query, papers, user=user)
            seen.append(reply)
            if reply["state"] != "working":
                return reply, seen
        return seen[-1], seen

    def suggestions(project_id=None, user=A):
        return with_db(ai_api.suggestions, clerk_user_id=user,
                       payload=ai_api.SuggestionsRequest(project_id=project_id))

    try:
        with_db(get_me, clerk_user_id=A)
        with_db(get_me, clerk_user_id=B)

        # ---- local only
        check("a non-loopback address is refused",
              _raises(require_loopback, "http://example.org:11434")
              and _raises(require_loopback, "https://10.0.0.5:6333")
              and _raises(require_loopback, "ftp://127.0.0.1:11434"))
        check("every loopback name is allowed",
              all(require_loopback(f"http://{host}:11434") is None
                  for host in ("127.0.0.1", "localhost")))
        check("a cloud model name is refused",
              _raises(require_local_model, "qwen3-coder:480b-cloud")
              and _raises(require_local_model, "SomeThing-CLOUD"))
        check("a local model name is allowed",
              require_local_model("qwen2.5:7b-instruct-q4_K_M") is None)

        fresh()
        was = settings.ollama_url
        settings.ollama_url = "http://example.org:11434"
        subqueries, reason, _ = decompose.propose(A, "anything")
        settings.ollama_url = was
        check("a non-loopback model service is unavailable, not used",
              subqueries == [] and reason == decompose.UNAVAILABLE
              and FakeOllama.calls == [])

        # ---- FR-1.1 decomposition
        fresh()
        FakeOllama.subqueries = ["molecular property prediction",
                                 "graph neural network training"]
        used = search("graph neural networks for molecules", decompose_it=True)
        decomposition = used["decomposition"]
        check("decomposition is used when it works",
              decomposition["status"] == "used"
              and decomposition["reason"] is None
              and len(decomposition["subqueries"]) == 2)
        check("it names the model and the time",
              decomposition["model"] == "fake-qwen"
              and decomposition["seconds"] >= 0.0)
        check("related queries go only to OpenAlex and Crossref",
              sorted(decomposition["sent_to"]) == ["crossref", "openalex"])
        check("OpenAlex and Crossref got the original and the related queries",
              set(sent_texts("openalex")) == {
                  "graph neural networks for molecules",
                  "molecular property prediction",
                  "graph neural network training"}
              and set(sent_texts("crossref")) == {
                  "graph neural networks for molecules",
                  "molecular property prediction",
                  "graph neural network training"})
        # arXiv rewrites a query into "all:word AND all:word", so it is
        # checked by how many requests it got and which words they carried.
        arxiv_sent = sent_texts("arxiv")
        check("the other two sources were asked once, for the original only",
              sent_texts("semantic_scholar")
              == ["graph neural networks for molecules"]
              and len(arxiv_sent) == 1
              and all(word in arxiv_sent[0]
                      for word in ("graph", "neural", "networks", "molecules"))
              and "molecular" not in arxiv_sent[0])

        fresh()
        off = search("graph neural networks for molecules")
        check("decomposition is off unless asked",
              off["decomposition"]["status"] == "off"
              and off["decomposition"]["subqueries"] == []
              and FakeOllama.calls == [])

        # T-01-1: a model that takes too long must not hold up the search.
        fresh()
        FakeOllama.subqueries = ["something useful"]
        FakeOllama.delay = 1.2
        real_budget = settings.decompose_budget_seconds
        settings.decompose_budget_seconds = 0.3
        started = time.monotonic()
        slow = search("federated learning on medical images", decompose_it=True)
        took = time.monotonic() - started
        settings.decompose_budget_seconds = real_budget
        FakeOllama.delay = 0.0
        check("T-01-1 an over-budget model gives reduced mode",
              slow["decomposition"]["status"] == "reduced"
              and slow["decomposition"]["reason"] == decompose.TOO_SLOW)
        check("T-01-1 the original query still ran everywhere",
              sorted({call["source"] for call in source_calls}) == sorted(ALL)
              and len(slow["results"]) > 0)
        check("T-01-1 the search was not held up for long", took < 4.0)

        fresh()
        FakeOllama.loaded = set()
        cold = search("retrieval augmented generation", decompose_it=True)
        check("a model that is not loaded gives reduced mode",
              cold["decomposition"]["status"] == "reduced"
              and cold["decomposition"]["reason"] == decompose.MODEL_LOADING)
        check("the original query still ran", len(cold["results"]) > 0)
        # The background load should have been started for next time.
        for _ in range(40):
            if "fake-qwen" in FakeOllama.loaded:
                break
            time.sleep(0.05)
        check("the model is loaded in the background for next time",
              "fake-qwen" in FakeOllama.loaded)

        fresh()
        FakeOllama.subqueries = ["one good subquery"]
        held = decompose._generating.acquire(blocking=False)
        busy = search("vector databases", decompose_it=True)
        if held:
            decompose._generating.release()
        check("a busy model gives reduced mode",
              busy["decomposition"]["status"] == "reduced"
              and busy["decomposition"]["reason"] == decompose.BUSY)

        fresh()
        FakeOllama.subqueries = []
        empty = search("a topic with no ideas", decompose_it=True)
        check("nothing usable back is not an error",
              empty["decomposition"]["status"] == "not_needed"
              and empty["decomposition"]["reason"] == decompose.NO_SUBQUERIES)

        fresh()
        FakeOllama.bad_json = True
        FakeOllama.subqueries = ["ignored"]
        garbled = search("another topic", decompose_it=True)
        check("an unreadable answer is not an error",
              garbled["decomposition"]["status"] == "not_needed")

        fresh()
        FakeOllama.status = 500
        broken = search("a third topic", decompose_it=True)
        check("a refusing model service gives reduced mode",
              broken["decomposition"]["status"] == "reduced"
              and broken["decomposition"]["reason"] in (
                  decompose.UNAVAILABLE, decompose.TOO_SLOW))

        fresh()
        FakeOllama.subqueries = ["anything at all"]
        sources_off = search("only arxiv enabled", decompose_it=True)
        with_db(update_me, clerk_user_id=A, payload=PreferencesUpdate(
            academic_role=None, institution=None, research_interests=["NLP"],
            citation_style="IEEE", enabled_sources=["arxiv"]))
        fresh()
        FakeOllama.subqueries = ["anything at all"]
        no_targets = search("only arxiv enabled", decompose_it=True)
        check("no model call when neither source that takes them is on",
              no_targets["decomposition"]["status"] == "not_needed"
              and FakeOllama.calls == [])
        with_db(update_me, clerk_user_id=A, payload=PreferencesUpdate(
            academic_role=None, institution=None,
            research_interests=["NLP", "graph neural networks"],
            citation_style="IEEE", enabled_sources=list(ALL)))

        # ---- validation of what the model returns
        check("only short plain distinct subqueries survive",
              decompose.tidy([
                  "  spaced   out  words ",
                  "spaced out words",
                  "x" * 101,
                  "graph neural networks for molecules",
                  "bad\x00control",
                  42,
                  "another good one",
                  "a fourth one",
                  "a fifth one",
              ], "graph neural networks for molecules")
              == ["spaced out words", "badcontrol", "another good one"])
        check("at most three come back",
              len(decompose.tidy(
                  [f"idea number {n}" for n in range(10)], "topic")) == 3)

        # ---- subqueries are remembered
        fresh()
        FakeOllama.subqueries = ["remembered idea"]
        search("a remembered topic", decompose_it=True)
        before = len([c for c in FakeOllama.calls if c[1].startswith("/api/generate")])
        search("a remembered topic", decompose_it=True)
        after = len([c for c in FakeOllama.calls if c[1].startswith("/api/generate")])
        check("the same query does not ask the model twice",
              before == 1 and after == 1)
        service.clear_user(A)
        search("a remembered topic", decompose_it=True)
        again = len([c for c in FakeOllama.calls if c[1].startswith("/api/generate")])
        check("clearing a user forgets their related queries", again == 2)

        # ---- FR-1.2 suggestions
        fresh()
        project = with_db(create_project, clerk_user_id=A,
                          payload=ProjectCreate(name="Discovery"))
        titles = [
            "Graph Neural Networks For Molecules",
            "Graph Neural Networks For Proteins",
            "A Survey Of Vector Databases",
        ]
        for title in titles:
            with_db(save_paper, clerk_user_id=A, project_id=project.id,
                    response=Response(status_code=201),
                    payload=PaperIn(
                        title=title,
                        sources=[{"source": "arxiv", "source_id": title}]))

        FakeOllama.calls.clear()
        terms = suggestions(project.id).terms
        check("T-01-2 suggestions make no model call", FakeOllama.calls == [])
        check("suggestions include the reader's own interests",
              "graph neural networks" in [t.casefold() for t in terms])
        check("suggestions include saved titles",
              "Graph Neural Networks For Molecules" in terms)
        check("a phrase shared by two titles is offered",
              any(t.casefold() == "graph neural networks" for t in terms))
        check("a phrase in only one title is not",
              not any(t.casefold() == "vector databases" and t.islower()
                      for t in terms if t.count(" ") == 1 and t.islower()))
        check("at most two hundred terms", len(suggestions(project.id).terms) <= 200)
        check("no project means interests only",
              suggestions(None).terms == ["NLP", "graph neural networks"])
        check("another reader's project is not found",
              status_of(lambda: suggestions(project.id, user=B)) == 404)
        check("an unknown project is not found",
              status_of(lambda: suggestions(uuid.uuid4())) == 404)
        check("filler-only phrases are left out",
              ai_api.phrases_in_titles(["of the thing", "of the other"])
              == [])

        # ---- FR-1.4 and FR-1.5 ranking
        fresh()
        FakeQdrant.points.clear()
        FakeQdrant.collection_exists = False
        papers = [
            {"id": "p1", "title": "Vector Database Benchmarks",
             "abstract": "Benchmarking vector databases for search."},
            {"id": "p2", "title": "Graph Neural Networks For Molecules",
             "abstract": "Graph neural networks predict molecular properties."},
            {"id": "p3", "title": "Graph Neural Networks For Molecules",
             "abstract": "Graph neural networks predict molecular properties."},
            {"id": "p4", "title": "A Paper With No Abstract"},
        ]
        first = rank("graph neural networks molecular properties", papers)
        check("ranking works a few papers at a time",
              first["state"] == "working" and first["total"] == 3
              and first["done"] <= ranking.BATCH)
        check("the collection is created when missing",
              FakeQdrant.collection_exists is True)

        ready, rounds = rank_until_ready(
            "graph neural networks molecular properties", papers)
        check("ranking becomes ready", ready["state"] == "ready")
        # Four papers, two of them identical, so only three texts exist.
        check("T-01-4 duplicate metadata is embedded once",
              len(papers) == 4 and first["total"] == 3
              and len(FakeQdrant.points) == 3 and len(rounds) >= 1)
        order = [row["id"] for row in ready["order"]]
        check("T-01-4 the most similar paper comes first",
              order[0] in ("p2", "p3"))
        check("T-01-4 identical papers keep the order they arrived in",
              order.index("p2") < order.index("p3"))
        check("T-01-4 a paper with no abstract is marked",
              next(row for row in ready["order"]
                   if row["id"] == "p4")["missing_abstract"] is True
              and next(row for row in ready["order"]
                       if row["id"] == "p2")["missing_abstract"] is False)
        check("every paper gets a score",
              all(isinstance(row["score"], float) for row in ready["order"]))
        check("the vector store keeps no text",
              all(set(point["payload"]) == {"user_id", "model", "text_hash"}
                  for point in FakeQdrant.points.values()))

        check("a paper with no abstract still uses its other metadata",
              ranking.embed_text(
                  {"title": "T", "venue": "A Journal", "year": 2023})
              == ("T. A Journal. 2023", True))
        check("text is cut to the configured length",
              len(ranking.embed_text(
                  {"title": "x" * 900, "abstract": "y" * 900})[0])
              <= settings.embed_text_chars)

        # ownership: another reader must index for themselves
        theirs = rank("graph neural networks molecular properties", papers,
                      user=B)
        check("another reader starts from nothing",
              theirs["state"] == "working")
        owners = {point["payload"]["user_id"]
                  for point in FakeQdrant.points.values()}
        check("points are kept per reader", len(owners) == 2)

        fresh()
        FakeOllama.status = 500
        unavailable = rank("anything", papers)
        check("an unreachable model service says so safely",
              unavailable["state"] == "unavailable"
              and "not answering" in unavailable["message"])
        FakeOllama.status = 200
        FakeQdrant.status = 500
        no_store = rank("anything", papers)
        check("an unreachable vector store says so safely",
              no_store["state"] == "unavailable")
        FakeQdrant.status = 200

        check("too many papers are refused",
              _raises_validation(
                  ai_api.RankRequest,
                  query="x",
                  papers=[{"id": str(n), "title": "t"} for n in range(401)]))
        check("four hundred papers are allowed",
              ai_api.RankRequest(
                  query="x",
                  papers=[{"id": str(n), "title": "t"} for n in range(400)]
              ) is not None)

        # ---- T-01-5 searching and ranking saves nothing
        fresh()
        FakeQdrant.points.clear()
        before_rows = _saved_count(session, SavedPaper)
        search("graph neural networks for molecules", decompose_it=True)
        rank_until_ready("graph neural networks", papers)
        check("T-01-5 searching and ranking save no paper",
              _saved_count(session, SavedPaper) == before_rows)

        keep = {"title": "Graph Neural Networks For Molecules",
                "sources": [{"source": "arxiv", "source_id": "gnn"}],
                "doi": "10.5/gnn"}
        with_db(save_paper, clerk_user_id=A, project_id=project.id,
                response=Response(status_code=201), payload=PaperIn(**keep))
        after_one = _saved_count(session, SavedPaper)
        with_db(save_paper, clerk_user_id=A, project_id=project.id,
                response=Response(status_code=201), payload=PaperIn(**keep))
        check("T-01-5 saving the same paper twice keeps one",
              _saved_count(session, SavedPaper) == after_one
              and after_one == before_rows + 1)

        # ---- warm-up
        fresh()
        FakeOllama.loaded = set()
        warmed = with_db(ai_api.warm_up_model, clerk_user_id=A)
        check("warm-up loads the model and reports how long it took",
              warmed.state == "ready" and warmed.model == "fake-qwen"
              and warmed.load_seconds is not None)
        again_warm = with_db(ai_api.warm_up_model, clerk_user_id=A)
        check("warm-up on an already loaded model reports no load time",
              again_warm.state == "ready" and again_warm.load_seconds is None)
        FakeOllama.status = 500
        FakeOllama.loaded = set()
        cold_fail = with_db(ai_api.warm_up_model, clerk_user_id=A)
        check("warm-up says unavailable when the service refuses",
              cold_fail.state == "unavailable"
              and cold_fail.load_seconds is None)
        FakeOllama.status = 200

        # ---- deletion removes only that user's vectors
        fresh()
        FakeQdrant.points.clear()
        rank_until_ready("graph neural networks", papers, user=A)
        rank_until_ready("graph neural networks", papers, user=B)
        owners_before = {point["payload"]["user_id"]
                         for point in FakeQdrant.points.values()}
        check("both readers have vectors", len(owners_before) == 2)

        with session.SessionLocal() as db:
            owner_a = str(get_me(clerk_user_id=A, db=db).id)
        with session.SessionLocal() as db:
            deletion.purge_records(db, A)
        left = {point["payload"]["user_id"]
                for point in FakeQdrant.points.values()}
        check("deletion removes that reader's vectors", owner_a not in left)
        check("the other reader keeps theirs", len(left) == 1)

        FakeQdrant.collection_exists = False
        with session.SessionLocal() as db:
            get_me(clerk_user_id="test_discovery_c", db=db)
        with session.SessionLocal() as db:
            deletion.purge_records(db, "test_discovery_c")
        check("a missing collection counts as done", True)

        FakeQdrant.status = 500
        with session.SessionLocal() as db:
            get_me(clerk_user_id="test_discovery_d", db=db)
        failed = False
        try:
            with session.SessionLocal() as db:
                deletion.purge_records(db, "test_discovery_d")
        except Exception:
            failed = True
        FakeQdrant.status = 200
        check("an unreachable vector store fails the step so it can be retried",
              failed)

        check("routes exist",
              "post" in app.openapi()["paths"].get("/api/v1/ai/warm-up", {})
              and "post" in app.openapi()["paths"].get("/api/v1/search/rank", {})
              and "post" in app.openapi()["paths"].get("/api/v1/suggestions", {}))
        check("search takes a decompose flag",
              "decompose" in app.openapi()["components"]["schemas"]
              ["SearchRequest"]["properties"])
    finally:
        fake_cache.reachable = real_reachable
        fake_cache.delete_user_keys = real_delete_keys
        settings.database_url = REAL_URL


def _raises(function, *args):
    try:
        function(*args)
    except Exception:
        return True
    return False


def _raises_validation(model, **kwargs):
    try:
        model(**kwargs)
    except ValidationError:
        return True
    return False


def _saved_count(session_module, model):
    with session_module.SessionLocal() as db:
        return db.execute(select(func.count()).select_from(model)).scalar_one()


try:
    try:
        run()
    finally:
        if "app.db.session" in sys.modules:
            sys.modules["app.db.session"].engine.dispose()
        ollama_server.shutdown()
        qdrant_server.shutdown()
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
