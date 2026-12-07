"""One-run check for search (FR-1.3, FR-1.6, FR-SYS-4), backend part.

Normal run: offline and safe. It uses sample source replies, a temporary
database and fake keys. Nothing is sent to any academic source.

    python backend/tests/check_search.py

Live run: sends one test phrase to the four real sources and prints what
came back. It never prints your keys.

    python backend/tests/check_search.py --live
"""
import json
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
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


def live():
    from app.search import service

    phrase = "retrieval augmented generation"
    print(f'Live search for "{phrase}"\n')
    reply = service.run_search("live-test", phrase, list(ALL)).model_dump()
    for item in reply["sources"]:
        extra = f" - {item['message']}" if item["message"] else ""
        print(f"{item['source']:18} {item['status']:13} {item['result_count']} results{extra}")
    print(f"\n{len(reply['results'])} papers after removing duplicates. First 5:")
    for paper in reply["results"][:5]:
        names = ", ".join(s["source"] for s in paper["sources"])
        title = paper["title"][:80].encode("ascii", "replace").decode()
        print(f"- {title} ({paper['year'] or 'unknown year'}) [{names}]")


if "--live" in sys.argv:
    live()
    sys.exit(0)

from alembic import command
from alembic.config import Config
from pydantic import SecretStr, ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from app.core.config import settings

# Point the application at a throwaway database before anything else loads.
REAL_URL = settings.database_url
TEMP_DB = "scholix_check_" + uuid.uuid4().hex[:12]
admin = create_engine(REAL_URL, isolation_level="AUTOCOMMIT")
with admin.connect() as connection:
    connection.execute(text(f'CREATE DATABASE "{TEMP_DB}"'))
settings.database_url = make_url(REAL_URL).set(database=TEMP_DB).render_as_string(
    hide_password=False)

results = []


def check(name, ok):
    results.append(bool(ok))
    print("PASS" if ok else "FAIL", name)


# ---------------------------------------------------------------- sample replies

DOI = "10.18653/v1/2023.emnlp-main.495"

SEMANTIC = {"total": 2, "offset": 0, "data": [
    {"paperId": "abc123", "externalIds": {"DOI": DOI, "ArXiv": "2305.06983"},
     "url": "https://www.semanticscholar.org/paper/abc123", "abstract": None,
     "title": "Active Retrieval Augmented Generation",
     "authors": [{"name": "Zhengbao Jiang"}, {"name": "Frank F. Xu"}],
     "year": 2023, "venue": "EMNLP", "citationCount": 1500, "isOpenAccess": True,
     "openAccessPdf": {"url": ""}, "publicationTypes": ["Conference"],
     "fieldsOfStudy": ["Computer Science"]},
    {"paperId": "def456", "externalIds": {}, "url": "javascript:alert(1)",
     "title": "Unsafe Link Paper", "abstract": "Some text.", "authors": [],
     "year": None, "venue": "", "citationCount": None, "isOpenAccess": False,
     "openAccessPdf": None, "publicationTypes": None, "fieldsOfStudy": None},
]}


def work(number, title, doi, year, author, cited, oa, pdf, arxiv=None, words=None):
    ids = {"openalex": f"https://openalex.org/W{number}"}
    if arxiv:
        ids["arxiv"] = f"https://arxiv.org/abs/{arxiv}"
    return {
        "id": f"https://openalex.org/W{number}",
        "doi": f"https://doi.org/{doi}" if doi else None,
        "title": title, "display_name": title, "publication_year": year,
        "type": "conference-paper", "language": "en", "cited_by_count": cited,
        "ids": ids, "open_access": {"is_oa": oa},
        "best_oa_location": {"pdf_url": pdf} if pdf else None,
        "primary_location": {"landing_page_url": f"https://example.org/{number}",
                             "source": {"display_name": "Test Venue"}},
        "primary_topic": {"field": {"display_name": "Computer Science"}},
        "authorships": [{"author": {"display_name": author}}],
        "abstract_inverted_index": words,
    }


OPENALEX = {"meta": {"count": 3}, "results": [
    work(1, "Active <i>Retrieval</i> Augmented Generation", DOI, 2023,
         "Zhengbao Jiang", 2027, True, "https://aclanthology.org/x.pdf",
         arxiv="2305.06983", words={"Despite": [0], "progress": [2], "great": [1]}),
    work(2, "RAGAs: Automated Evaluation of Retrieval Augmented Generation",
         "10.18653/v1/2024.eacl-demo.16", 2024, "Shahul Es", 2121, True, None),
    work(3, "Shared Title Study", None, 2022, "Maria Lopez", 5, False, None),
]}


def entry(ident, title, year, author):
    return (f"<entry><id>http://arxiv.org/abs/{ident}</id><title>{title}</title>"
            f"<published>{year}-05-11T00:00:00Z</published>"
            f"<summary>Preprint text.</summary><author><name>{author}</name></author>"
            f'<link href="https://arxiv.org/abs/{ident}" rel="alternate" type="text/html"/>'
            f'<link href="https://arxiv.org/pdf/{ident}" rel="related" '
            f'type="application/pdf" title="pdf"/>'
            f'<arxiv:primary_category term="cs.CL"/></entry>')


ARXIV = ('<?xml version="1.0" encoding="UTF-8"?>'
         '<feed xmlns="http://www.w3.org/2005/Atom" '
         'xmlns:arxiv="http://arxiv.org/schemas/atom">'
         + entry("2305.06983v2", "Active Retrieval\n   Augmented Generation", 2023,
                 "Zhengbao Jiang")
         + entry("2309.15217v2",
                 "Ragas: Automated Evaluation of Retrieval Augmented Generation",
                 2023, "Shahul Es")
         + entry("2201.00001v1", "Shared title study.", 2022, "M. Lopez")
         + "</feed>")


def item(doi, title, year, **extra):
    base = {"DOI": doi, "title": [title], "issued": {"date-parts": [[year]]},
            "type": "journal-article", "URL": f"https://doi.org/{doi}",
            "is-referenced-by-count": 1}
    base.update(extra)
    return base


PI = [{"given": "Wenyi", "family": "Pi"}]
CROSSREF = {"status": "ok", "message": {"total-results": 4, "items": [
    item("10.1002/chapter-x", "No Author Chapter", 2026, link=[
        {"URL": "https://onlinelibrary.wiley.com/doi/pdf/x",
         "content-type": "application/pdf", "intended-application": "text-mining"}]),
    item(DOI.upper(), "Active Retrieval Augmented Generation", 2023,
         **{"is-referenced-by-count": 900}),
    item("10.59350/aaa", "Duplicate Posted Title", 2024, author=PI,
         abstract="<jats:p>&lt;strong&gt;How&lt;/strong&gt; to retrieve when p &lt; 0.05</jats:p>"),
    item("10.59350/bbb", "Duplicate Posted Title", 2024, author=PI),
]}}

GOOD = {
    "semantic_scholar": json.dumps(SEMANTIC).encode(),
    "openalex": json.dumps(OPENALEX).encode(),
    "arxiv": ARXIV.encode(),
    "crossref": json.dumps(CROSSREF).encode(),
}


def run():
    command.upgrade(Config(str(BACKEND / "alembic.ini")), "head")

    from fastapi import HTTPException

    from app.api import deletion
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
    from app.api.me import PreferencesUpdate, get_me, update_me
    from app.api.search import SearchRequest, search_papers
    from app.db import session
    from app.db.models import DeletionRequest
    from app.main import app
    from app.search import http, service

    if session.engine.url.database != TEMP_DB:
        raise SystemExit("Stopped: the temporary database is not in use.")

    real_fetch = http.fetch
    real_clock = service.clock
    real = {name: getattr(service, name) for name in (
        "DEADLINE_SECONDS", "RETRY_DELAY_SECONDS")}
    real_intervals = dict(service.MIN_INTERVAL_SECONDS)
    real_keys = (settings.openalex_api_key, settings.semantic_scholar_api_key)
    settings.openalex_api_key = SecretStr("")
    settings.semantic_scholar_api_key = SecretStr("")

    calls = []
    plan = {}
    lock = threading.Lock()
    now = [1000.0]

    def fake_fetch(url, headers, timeout):
        parts = urllib.parse.urlsplit(url)
        source = HOSTS.get(parts.hostname)
        with lock:
            calls.append({"source": source, "url": url, "parts": parts,
                          "query": urllib.parse.parse_qs(parts.query),
                          "headers": {k.lower(): v for k, v in headers.items()},
                          "timeout": timeout, "at": time.monotonic()})
            queue = plan.get(source)
            step = queue.pop(0) if queue else None
        if step is None:
            return http.HttpResponse(200, GOOD[source], {})
        if isinstance(step, Exception):
            raise step
        if callable(step):
            return step(source)
        status, body, extra = step
        return http.HttpResponse(status, body, extra)

    def slow(seconds):
        def step(source):
            time.sleep(seconds)
            return http.HttpResponse(200, GOOD[source], {})
        return step

    def fresh():
        service.reset_state()
        calls.clear()
        plan.clear()

    def asked(source=None):
        return sorted(c["source"] for c in calls) if source is None else [
            c for c in calls if c["source"] == source]

    def with_db(function, **kwargs):
        with session.SessionLocal() as db:
            return function(db=db, **kwargs)

    def search(query, user="test_search_a"):
        return with_db(search_papers, payload=SearchRequest(query=query),
                       clerk_user_id=user).model_dump()

    def status_of(error_call):
        try:
            error_call()
        except HTTPException as error:
            return error.status_code
        return None

    def sources(enabled, user="test_search_a"):
        with_db(update_me, clerk_user_id=user, payload=PreferencesUpdate(
            academic_role=None, institution=None, research_interests=[],
            citation_style="IEEE", enabled_sources=enabled))

    def state(reply, source):
        return next(s for s in reply["sources"] if s["source"] == source)

    def rejected(**body):
        try:
            SearchRequest(**body)
        except ValidationError:
            return True
        return False

    def titled(reply, start):
        return [r for r in reply["results"] if r["title"].lower().startswith(start.lower())]

    try:
        http.fetch = fake_fetch
        service.clock = lambda: now[0]
        service.RETRY_DELAY_SECONDS = 0.0
        for name in ALL:
            service.MIN_INTERVAL_SECONDS[name] = 0.0
        A, B = "test_search_a", "test_search_b"
        with_db(get_me, clerk_user_id=A)
        with_db(get_me, clerk_user_id=B)

        # ---- input
        check("blank query rejected", rejected(query="") and rejected(query="   "))
        check("over-long query rejected",
              rejected(query="a" * 301) and not rejected(query="a" * 300))
        check("control characters rejected", rejected(query="abc\x00def"))
        check("browser cannot choose sources", rejected(query="x", sources=["arxiv"]))

        # ---- a normal search
        fresh()
        full = search("  retrieval-augmented\n   generation ")
        check("query is tidied", full["query"] == "retrieval-augmented generation")
        check("each source asked exactly once", asked() == sorted(ALL))
        check("all sources report ok",
              [s["source"] for s in full["sources"]] == ALL
              and all(s["status"] == "ok" and not s["cached"] for s in full["sources"])
              and full["partial"] is False)
        check("counts per source",
              [s["result_count"] for s in full["sources"]] == [2, 3, 3, 4])
        check("ranking is labelled interim", full["ranking"] == "interim")
        check("duplicates removed (12 records become 8 papers)",
              len(full["results"]) == 8)
        ids = [r["id"] for r in full["results"]]
        check("result ids are unique", len(ids) == len(set(ids)))

        merged = full["results"][0]
        check("paper found by all four ranks first",
              sorted({s["source"] for s in merged["sources"]}) == sorted(ALL))
        check("merged identifiers",
              merged["doi"] == DOI and merged["arxiv_id"] == "2305.06983")
        check("merged citation count names its source",
              merged["citation_count"] == 1500
              and merged["citation_source"] == "semantic_scholar")
        check("each source keeps its own count",
              {s["source"]: s["citation_count"] for s in merged["sources"]} == {
                  "semantic_scholar": 1500, "openalex": 2027,
                  "arxiv": None, "crossref": 900})
        check("OpenAlex abstract rebuilt", merged["abstract"] == "Despite great progress")
        check("open access and PDF merged",
              merged["open_access"] is True
              and merged["pdf_url"].startswith("https://"))
        check("authors, year and venue present",
              merged["authors"] == ["Zhengbao Jiang", "Frank F. Xu"]
              and merged["year"] == 2023 and merged["venue"] == "EMNLP")

        shared = titled(full, "shared title")
        check("same title, year and first author merged",
              len(shared) == 1 and len(shared[0]["sources"]) == 2)
        ragas = titled(full, "ragas")
        check("same title, different year stays separate",
              sorted(r["year"] for r in ragas) == [2023, 2024])
        posted = titled(full, "duplicate posted")
        check("same title, different DOI stays separate",
              sorted(r["doi"] for r in posted) == ["10.59350/aaa", "10.59350/bbb"])
        check("HTML tags cleaned from abstracts",
              any(r["abstract"] == "How to retrieve when p < 0.05" for r in posted))
        check("HTML tags cleaned from titles",
              all("<" not in r["title"] and "\n" not in r["title"]
                  for r in full["results"]))

        unsafe = titled(full, "unsafe link")[0]
        check("unsafe link dropped", unsafe["url"] is None
              and all(s["url"] is None for s in unsafe["sources"]))
        check("missing values stay unknown",
              unsafe["authors"] == [] and unsafe["year"] is None
              and unsafe["citation_count"] is None and unsafe["citation_source"] is None
              and unsafe["pdf_url"] is None and unsafe["venue"] is None)
        preprint = next(r for r in ragas if r["year"] == 2023)
        check("arXiv paper: no invented citation count",
              preprint["citation_count"] is None and preprint["open_access"] is True
              and preprint["arxiv_id"] == "2309.15217")
        last = full["results"][-1]
        check("entry with no authors or abstract goes last",
              last["title"] == "No Author Chapter")
        check("Crossref text-mining link is not called open access",
              last["open_access"] is None and last["pdf_url"] is None)

        # ---- request format
        by = {c["source"]: c for c in calls}
        check("only secure addresses used",
              all(c["parts"].scheme == "https" for c in calls))
        check("Semantic Scholar gets hyphens as spaces",
              by["semantic_scholar"]["query"]["query"] == ["retrieval augmented generation"]
              and by["semantic_scholar"]["query"]["limit"] == ["20"])
        check("OpenAlex request",
              by["openalex"]["query"]["search"] == ["retrieval-augmented generation"]
              and by["openalex"]["query"]["per_page"] == ["20"])
        check("Crossref request",
              by["crossref"]["query"]["query.bibliographic"]
              == ["retrieval-augmented generation"]
              and by["crossref"]["query"]["rows"] == ["20"]
              and "mailto" not in by["crossref"]["query"])
        check("no keys sent when none are set",
              "api_key" not in by["openalex"]["query"]
              and all("x-api-key" not in c["headers"] for c in calls))
        check("every request has a time limit",
              all(0 < c["timeout"] <= service.DEADLINE_SECONDS for c in calls))

        fresh()
        search('Retrieval-Augmented Generation OR (the) "RAG":')
        check("arXiv query is cleaned",
              asked("arxiv")[0]["query"]["search_query"]
              == ["all:retrieval AND all:augmented AND all:generation AND all:rag"])
        fresh()
        symbols = search("???")
        check("nothing searchable: arXiv is not called",
              asked("arxiv") == [] and state(symbols, "arxiv")["status"] == "ok"
              and state(symbols, "arxiv")["result_count"] == 0)

        # ---- keys
        fresh()
        settings.openalex_api_key = SecretStr("oa-secret-test")
        settings.semantic_scholar_api_key = SecretStr("s2-secret-test")
        keyed = search("keys test")
        by = {c["source"]: c for c in calls}
        check("OpenAlex key sent to OpenAlex only",
              by["openalex"]["query"].get("api_key") == ["oa-secret-test"]
              and all("oa-secret-test" not in c["url"] + str(c["headers"])
                      for c in calls if c["source"] != "openalex"))
        check("Semantic Scholar key sent to Semantic Scholar only",
              by["semantic_scholar"]["headers"].get("x-api-key") == "s2-secret-test"
              and all("s2-secret-test" not in c["url"] + str(c["headers"])
                      for c in calls if c["source"] != "semantic_scholar"))
        check("keys never appear in the reply",
              "secret-test" not in json.dumps(keyed))
        fresh()
        plan["openalex"] = [OSError("failed https://x?api_key=oa-secret-test")] * 2
        leaked = search("keys failure")
        check("keys never appear in a failure reply",
              state(leaked, "openalex")["status"] == "error"
              and "secret-test" not in json.dumps(leaked))
        settings.openalex_api_key = SecretStr("")
        settings.semantic_scholar_api_key = SecretStr("")

        # ---- source choices
        fresh()
        sources(["openalex", "arxiv"])
        two = search("choices")
        check("switched-off sources receive no request",
              asked() == ["arxiv", "openalex"])
        check("reply lists only enabled sources",
              [s["source"] for s in two["sources"]] == ["openalex", "arxiv"])
        fresh()
        sources([])
        check("all off: clear message, nothing sent",
              status_of(lambda: search("nothing")) == 400 and calls == [])
        sources(list(ALL))

        # ---- cache
        fresh()
        first = search("cache test")
        calls.clear()
        again = search("CACHE   test")
        check("repeat search uses the cache",
              calls == [] and all(s["cached"] for s in again["sources"])
              and [r["id"] for r in again["results"]] == [r["id"] for r in first["results"]])
        search("cache test", user=B)
        check("cache is not shared between users", asked() == sorted(ALL))
        calls.clear()
        now[0] += service.CACHE_TTL_SECONDS + 1
        search("cache test")
        check("cache expires", asked() == sorted(ALL))

        # ---- failures
        fresh()
        plan["crossref"] = [(500, b"oops", {}), (500, b"oops", {})]
        broken = search("one broken")
        check("other sources still return results",
              broken["partial"] is True and len(broken["results"]) > 0
              and state(broken, "openalex")["status"] == "ok")
        check("failed source is named",
              state(broken, "crossref")["status"] == "error"
              and state(broken, "crossref")["message"])
        check("server error retried only once", len(asked("crossref")) == 2)
        calls.clear()
        retried = search("one broken")
        check("retry asks only the failed source", asked() == ["crossref"])
        ids = [r["id"] for r in retried["results"]]
        check("retry adds no duplicates",
              retried["partial"] is False and len(ids) == len(set(ids)) == 8)

        fresh()
        plan["openalex"] = [(502, b"", {})]
        healed = search("heals")
        check("short fault healed automatically",
              state(healed, "openalex")["status"] == "ok"
              and len(asked("openalex")) == 2 and len(healed["results"]) == 8)

        fresh()
        plan["openalex"] = [(403, b"{}", {})]
        refused = search("refused")
        check("refused request is not retried",
              state(refused, "openalex")["status"] == "error"
              and len(asked("openalex")) == 1)

        fresh()
        plan["openalex"] = [(200, b"<html>not json", {})]
        plan["arxiv"] = [(200, b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><feed/>', {})]
        garbled = search("garbled")
        check("unreadable replies handled",
              state(garbled, "openalex")["status"] == "error"
              and state(garbled, "arxiv")["status"] == "error"
              and state(garbled, "crossref")["status"] == "ok")

        fresh()
        plan["semantic_scholar"] = [(200, b'{"total": 0, "offset": 0}', {})]
        nothing = search("no matches")
        check("no matches is not an error",
              state(nothing, "semantic_scholar")["status"] == "ok"
              and state(nothing, "semantic_scholar")["result_count"] == 0)

        # ---- review fixes
        def replies(**chosen):
            fresh()
            empty = {"semantic_scholar": {"total": 0, "offset": 0},
                     "openalex": {"results": []},
                     "crossref": {"message": {"items": []}}}
            for name, body in empty.items():
                plan[name] = [(200, json.dumps(chosen.get(name, body)).encode(), {})]
            feed = chosen.get("arxiv", ARXIV.split("<entry>")[0] + "</feed>")
            plan["arxiv"] = [(200, feed.encode(), {})]

        lopez = [{"given": "Maria", "family": "Lopez"}]
        preprint = (ARXIV.split("<entry>")[0]
                    + entry("2401.00001v1", "One Paper", 2024, "Maria Lopez") + "</feed>")
        replies(
            openalex={"results": [work(9, "One Paper", "10.1000/x", 2024,
                                       "Maria Lopez", 3, True, None)]},
            crossref={"message": {"items": [
                item("10.1000/x", "One Paper", 2024, author=lopez)]}},
            arxiv=preprint)
        joined = search("preprint joins")
        check("preprint joins a paper already matched by DOI",
              len(joined["results"]) == 1
              and sorted(s["source"] for s in joined["results"][0]["sources"])
              == ["arxiv", "crossref", "openalex"])
        replies(
            openalex={"results": [work(9, "One Paper", "10.1000/x", 2024,
                                       "Maria Lopez", 3, True, None)]},
            crossref={"message": {"items": [
                item("10.1000/x", "One Paper", 2024, author=lopez),
                item("10.1000/y", "One Paper", 2024, author=lopez)]}},
            arxiv=preprint)
        apart = search("two dois")
        dois = [r["doi"] for r in apart["results"] if r["doi"]]
        check("two different DOIs are never joined through a preprint",
              sorted(dois) == ["10.1000/x", "10.1000/y"])

        replies()
        empty_ok = search("valid empty")
        check("empty replies count as no matches",
              empty_ok["results"] == [] and empty_ok["partial"] is False)
        replies(semantic_scholar={"message": "Internal error"},
                openalex={"error": "Invalid query"},
                crossref={"status": "failed", "message": "bad request"})
        wrong = search("error bodies")
        check("error replies are not shown as no matches",
              all(state(wrong, name)["status"] == "error"
                  for name in ("semantic_scholar", "openalex", "crossref")))

        # ---- rate limits and backoff
        fresh()
        plan["semantic_scholar"] = [(429, b"{}", {}), (429, b"{}", {})]
        limited = search("limit one")
        wait = state(limited, "semantic_scholar")["retry_after_seconds"]
        check("rate limit is disclosed",
              state(limited, "semantic_scholar")["status"] == "rate_limited"
              and wait == 5 and limited["partial"] is True)
        check("rate limit is not hammered", len(asked("semantic_scholar")) == 1)
        calls.clear()
        resting = search("limit two")
        check("limited source rests",
              asked("semantic_scholar") == []
              and state(resting, "semantic_scholar")["status"] == "rate_limited")
        now[0] += 6
        calls.clear()
        second = search("limit three")
        check("wait doubles after a second refusal",
              len(asked("semantic_scholar")) == 1
              and state(second, "semantic_scholar")["retry_after_seconds"] == 10)
        now[0] += 11
        recovered = search("limit four")
        check("source recovers", state(recovered, "semantic_scholar")["status"] == "ok")
        plan["semantic_scholar"] = [(429, b"{}", {})]
        reset = search("limit five")
        check("success resets the wait",
              state(reset, "semantic_scholar")["retry_after_seconds"] == 5)
        fresh()
        plan["openalex"] = [(429, b"{}", {"retry-after": "120"})]
        told = search("told to wait")
        check("source's own wait time is respected",
              state(told, "openalex")["retry_after_seconds"] == 120)

        # ---- timing
        fresh()
        for name in ALL:
            plan[name] = [slow(0.6)]
        start = time.monotonic()
        search("together")
        check("sources are searched together", time.monotonic() - start < 1.8)

        fresh()
        service.DEADLINE_SECONDS = 1.0
        plan["crossref"] = [slow(3.0)]
        start = time.monotonic()
        late = search("slow one")
        took = time.monotonic() - start
        check("slow source cannot hold up the search",
              took < 2.2 and state(late, "crossref")["status"] == "timeout"
              and state(late, "openalex")["status"] == "ok" and late["results"])
        time.sleep(2.5)
        service.DEADLINE_SECONDS = real["DEADLINE_SECONDS"]

        fresh()
        plan["crossref"] = [TimeoutError("slow")]
        timed = search("timed out")
        check("source timeout reported", state(timed, "crossref")["status"] == "timeout")

        fresh()
        for name in ALL:
            plan[name] = [(500, b"", {}), (500, b"", {})]
        down = search("all down")
        check("everything down: empty result with reasons",
              down["results"] == [] and down["partial"] is True
              and all(s["status"] == "error" for s in down["sources"]))

        fresh()
        service.MIN_INTERVAL_SECONDS["arxiv"] = 0.5
        search("pace one")
        search("pace two")
        times = [c["at"] for c in asked("arxiv")]
        check("arXiv requests are spaced out",
              len(times) == 2 and times[1] - times[0] >= 0.45)
        service.MIN_INTERVAL_SECONDS["arxiv"] = 0.0
        check("real arXiv spacing is at least 3 seconds",
              real_intervals["arxiv"] >= 3.0 and real_intervals["semantic_scholar"] >= 1.0
              and real_intervals["crossref"] >= 1.0)
        check("search time limit is within 10 seconds", 0 < real["DEADLINE_SECONDS"] < 10)

        # ---- deletion
        fresh()
        search("forget me", user=B)
        with session.SessionLocal() as db:
            deletion.purge_records(db, B)
        calls.clear()
        search("forget me", user=B)
        check("account deletion clears that user's cache", asked() == sorted(ALL))

        fresh()
        with session.SessionLocal() as db:
            db.add(DeletionRequest(clerk_user_id=A, steps={
                "files": "pending", "records": "pending", "identity": "pending"}))
            db.commit()
        check("blocked while account is being deleted",
              status_of(lambda: search("blocked")) == 403 and calls == [])

        # ---- real network guard (nothing is sent)
        try:
            real_fetch("http://example.org/", {}, 1.0)
            insecure = False
        except OSError:
            insecure = True
        check("insecure addresses are refused", insecure)

        check("search route exists",
              "post" in app.openapi()["paths"].get("/api/v1/search", {}))
    finally:
        fake_vectors.delete_user = real_delete_user
        fake_cache.reachable = real_reachable
        fake_cache.delete_user_keys = real_delete_keys
        http.fetch = real_fetch
        service.clock = real_clock
        for name, value in real.items():
            setattr(service, name, value)
        service.MIN_INTERVAL_SECONDS.update(real_intervals)
        settings.openalex_api_key, settings.semantic_scholar_api_key = real_keys
        service.reset_state()


def refused_without_sign_in():
    request = urllib.request.Request(
        "http://127.0.0.1:8000/api/v1/search", data=b'{"query":"test"}', method="POST",
        headers={"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(request, timeout=10)
    except urllib.error.HTTPError as error:
        return error.code == 401
    except urllib.error.URLError:
        print("     (is the backend running?)")
    return False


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

check("search without sign-in refused", refused_without_sign_in())

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
