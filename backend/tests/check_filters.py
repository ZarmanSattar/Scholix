"""One-run check for search filters and presets (FR-2.1 to FR-2.5).

Normal run: offline and safe. It uses sample source replies, a temporary
database and fake keys. Nothing is sent to any academic source.

    python backend/tests/check_filters.py

Live run: sends ONE filtered search to the four real sources and prints
what came back. It never prints your keys or any address.

    python backend/tests/check_filters.py --live
"""
import json
import sys
import threading
import urllib.parse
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
    from app.search.filters import SearchFilters

    phrase = "retrieval augmented generation"
    chosen = SearchFilters(
        year_from=2022,
        year_to=2024,
        types=["journal_article"],
        min_citations=5,
        field="computer_science",
    )
    print(f'Live filtered search for "{phrase}"')
    print("filters: years 2022-2024, journal articles, 5+ citations, "
          "computer science\n")

    reply = service.run_search("live-filters", phrase, list(ALL), chosen)
    data = reply.model_dump()

    for item in data["sources"]:
        applied = ", ".join(item["filtered_at_source"]) or "none"
        extra = f" - {item['message']}" if item["message"] else ""
        print(f"{item['source']:18} {item['status']:13} "
              f"{item['result_count']:3} read   at source: {applied}{extra}")

    print(f"\nkept {len(data['results'])} papers; "
          f"hidden {data['hidden']['total']}")
    for reason in data["hidden"]["reasons"]:
        print(f"  {reason['filter']:12} "
              f"{reason['unknown']} unknown, "
              f"{reason['not_matching']} not matching")
    for paper in data["results"][:5]:
        title = paper["title"][:70].encode("ascii", "replace").decode()
        kinds = ",".join(paper["kinds"]) or "unknown"
        print(f"- {title} ({paper['year'] or '?'}) [{kinds}]")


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
TEMP_DB = "scholix_filters_" + uuid.uuid4().hex[:12]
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

SEMANTIC = {"total": 2, "offset": 0, "data": [
    {"paperId": "s1", "externalIds": {"DOI": "10.1/s1"},
     "url": "https://semanticscholar.org/s1",
     "title": "Graph Learning Methods", "abstract": "About graphs.",
     "authors": [{"name": "Ada Lovelace"}], "year": 2022, "venue": "EMNLP",
     "citationCount": 10, "isOpenAccess": True,
     "openAccessPdf": {"url": "https://example.org/s1.pdf"},
     "publicationTypes": ["JournalArticle", "Review"],
     "fieldsOfStudy": ["Computer Science"]},
    {"paperId": "s2", "externalIds": {"DOI": "10.1/s2"}, "url": None,
     "title": "Mystery Paper", "abstract": None, "authors": [],
     "year": None, "venue": None, "citationCount": None,
     "openAccessPdf": None, "publicationTypes": None, "fieldsOfStudy": None},
]}


def work(number, title, doi, year, kind, venue_type, field, cited, oa, pdf,
         language, venue):
    return {
        "id": f"https://openalex.org/W{number}",
        "doi": f"https://doi.org/{doi}",
        "title": title, "display_name": title, "publication_year": year,
        "type": kind, "language": language, "cited_by_count": cited,
        "ids": {"openalex": f"https://openalex.org/W{number}"},
        "open_access": {"is_oa": oa},
        "best_oa_location": {"pdf_url": pdf} if pdf else None,
        "primary_location": {"landing_page_url": f"https://example.org/{number}",
                             "source": {"display_name": venue,
                                        "type": venue_type}},
        "primary_topic": ({"field": {"display_name": field}} if field else None),
        "authorships": [{"author": {"display_name": f"Writer {number}"}}],
        "abstract_inverted_index": None,
    }


OPENALEX = {"meta": {"count": 3}, "results": [
    work(1, "Neural Retrieval Systems", "10.1/o1", 2019, "article", "journal",
         "Computer Science", 50, True, "https://example.org/o1.pdf", "en",
         "SIGIR"),
    work(2, "Ambiguous Article", "10.1/o2", 2022, "article", None,
         "Physics and Astronomy", 3, False, None, "de", "Unknown Venue"),
    work(3, "Dataset Release", "10.1/o3", 2023, "dataset", "repository",
         "Dentistry", 0, True, "https://example.org/o3.pdf", "en", "Zenodo"),
]}


def entry(ident, title, year, category, author):
    return (f"<entry><id>http://arxiv.org/abs/{ident}</id><title>{title}</title>"
            f"<published>{year}-05-11T00:00:00Z</published>"
            f"<summary>Preprint text.</summary><author><name>{author}</name></author>"
            f'<link href="https://arxiv.org/abs/{ident}" rel="alternate" type="text/html"/>'
            f'<link href="https://arxiv.org/pdf/{ident}" rel="related" '
            f'type="application/pdf" title="pdf"/>'
            f'<arxiv:primary_category term="{category}"/></entry>')


ARXIV = ('<?xml version="1.0" encoding="UTF-8"?>'
         '<feed xmlns="http://www.w3.org/2005/Atom" '
         'xmlns:arxiv="http://arxiv.org/schemas/atom">'
         + entry("2301.00001v1", "Preprint On Graphs", 2023, "cs.CL", "Grace Hopper")
         + entry("2302.00002v1", "Preprint On Numbers", 2021, "math.CO", "Emmy Noether")
         + "</feed>")


def item(doi, title, year, kind, cited, language, venue, author):
    return {"DOI": doi, "title": [title], "issued": {"date-parts": [[year]]},
            "type": kind, "URL": f"https://doi.org/{doi}",
            "is-referenced-by-count": cited, "language": language,
            "container-title": [venue],
            "author": [{"given": author, "family": "Smith"}]}


CROSSREF = {"status": "ok", "message": {"total-results": 3, "items": [
    item("10.2/c1", "Conference Work", 2024, "proceedings-article", 5, "en",
         "NeurIPS Proceedings", "Carl"),
    item("10.2/c2", "A Long Book", 2020, "monograph", 100, "fr",
         "Book Series", "Dana"),
    item("10.2/c3", "Odd Thing", 2022, "dataset", 1, "en", "Repo", "Eve"),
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

    from app.api import deletion, exports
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
    from app.api.filter_presets import (
        PresetCreate, create_preset, delete_preset, list_presets,
    )
    from app.api.me import PreferencesUpdate, get_me, update_me
    from app.api.search import SearchRequest, search_papers
    from app.db import session
    from app.db.models import FilterPreset
    from app.main import app
    from app.search import http, service, taxonomy
    from app.search.filters import SearchFilters
    from app.search.screening import screen

    if session.engine.url.database != TEMP_DB:
        raise SystemExit("Stopped: the temporary database is not in use.")

    real_fetch = http.fetch
    real_keys = (settings.openalex_api_key, settings.semantic_scholar_api_key)
    settings.openalex_api_key = SecretStr("")
    settings.semantic_scholar_api_key = SecretStr("")

    calls = []
    lock = threading.Lock()

    def fake_fetch(url, headers, timeout):
        parts = urllib.parse.urlsplit(url)
        source = HOSTS.get(parts.hostname)
        with lock:
            calls.append({
                "source": source,
                "raw": parts.query,
                "query": urllib.parse.parse_qs(parts.query),
                "headers": {k.lower(): v for k, v in headers.items()},
            })
        return http.HttpResponse(200, GOOD[source], {})

    def fresh():
        service.reset_state()
        calls.clear()

    def asked(source=None):
        return sorted(c["source"] for c in calls) if source is None else [
            c for c in calls if c["source"] == source]

    def with_db(function, **kwargs):
        with session.SessionLocal() as db:
            return function(db=db, **kwargs)

    def search(query, filters=None, user="test_filters_a"):
        body = {"query": query}
        if filters is not None:
            body["filters"] = filters
        return with_db(search_papers, payload=SearchRequest(**body),
                       clerk_user_id=user).model_dump()

    def status_of(error_call):
        try:
            error_call()
        except HTTPException as error:
            return error.status_code
        return None

    def detail_of(error_call):
        try:
            error_call()
        except HTTPException as error:
            return error.detail
        return None

    def sources_for(enabled, user="test_filters_a"):
        with_db(update_me, clerk_user_id=user, payload=PreferencesUpdate(
            academic_role=None, institution=None, research_interests=[],
            citation_style="IEEE", enabled_sources=enabled))

    def state(reply, source):
        return next(s for s in reply["sources"] if s["source"] == source)

    def paper(reply, start):
        return next(r for r in reply["results"]
                    if r["title"].lower().startswith(start.lower()))

    def rejected(**body):
        try:
            SearchFilters(**body)
        except ValidationError:
            return True
        return False

    def hidden_for(reply, name):
        for reason in reply["hidden"]["reasons"]:
            if reason["filter"] == name:
                return (reason["unknown"], reason["not_matching"])
        return None

    try:
        http.fetch = fake_fetch
        for name in ALL:
            service.MIN_INTERVAL_SECONDS[name] = 0.0
        A, B = "test_filters_a", "test_filters_b"
        with_db(get_me, clerk_user_id=A)
        with_db(get_me, clerk_user_id=B)

        # ---- FR-2.1 to FR-2.3: the filter shape
        check("years outside 1900-2100 rejected",
              rejected(year_from=1899) and rejected(year_to=2101))
        check("year from after year to rejected",
              rejected(year_from=2024, year_to=2020)
              and not rejected(year_from=2020, year_to=2020))
        check("unknown paper type rejected", rejected(types=["thesis"]))
        check("repeated types collapse",
              SearchFilters(types=["review", "review", "book"]).types
              == ["review", "book"])
        check("empty lists mean no filter",
              SearchFilters(types=[]).types is None
              and SearchFilters(sources=[]).sources is None)
        check("citations outside 1-1000000 rejected",
              rejected(min_citations=0) and rejected(min_citations=1000001))
        check("unknown field and language rejected",
              rejected(field="astrology") and rejected(language="xx"))
        check("venue is tidied, blank means none",
              SearchFilters(venue="  ACL   2024 ").venue == "ACL 2024"
              and SearchFilters(venue="   ").venue is None)
        check("venue length and control characters rejected",
              rejected(venue="x" * 101) and rejected(venue="a\x00b"))
        check("unknown filter key rejected", rejected(nonsense=1))
        check("sources alone is not an active filter",
              SearchFilters(sources=["arxiv"]).active is False
              and SearchFilters(venue="ACL").active is True)
        check("browser cannot choose sources at the top level",
              _rejects_top_level_sources(SearchRequest))

        # ---- FR-2.4: normalising each source's vocabulary
        fresh()
        plain = search("graph learning")
        check("all ten records become ten papers",
              len(plain["results"]) == 10 and plain["filters_active"] is False)
        check("no filters: nothing hidden and nothing claimed at source",
              plain["hidden"]["total"] == 0
              and all(s["filtered_at_source"] == [] for s in plain["sources"]))

        check("Semantic Scholar uses every publication type",
              paper(plain, "graph learning")["kinds"]
              == ["journal_article", "review"])
        check("Semantic Scholar field mapped",
              paper(plain, "graph learning")["field_tags"] == ["computer_science"])
        check("missing type and field stay empty",
              paper(plain, "mystery")["kinds"] == []
              and paper(plain, "mystery")["field_tags"] == [])
        check("OpenAlex article in a journal is a journal article",
              paper(plain, "neural retrieval")["kinds"] == ["journal_article"])
        check("OpenAlex article with no venue type claims nothing",
              paper(plain, "ambiguous")["kinds"] == [])
        check("OpenAlex unmapped type becomes other",
              paper(plain, "dataset release")["kinds"] == ["other"])
        check("OpenAlex unmapped field stays empty",
              paper(plain, "dataset release")["field_tags"] == [])
        check("OpenAlex physics field mapped",
              paper(plain, "ambiguous")["field_tags"] == ["physics"])
        check("arXiv is a preprint, category gives the field",
              paper(plain, "preprint on graphs")["kinds"] == ["preprint"]
              and paper(plain, "preprint on graphs")["field_tags"]
              == ["computer_science"]
              and paper(plain, "preprint on numbers")["field_tags"]
              == ["mathematics"])
        check("Crossref types mapped",
              paper(plain, "conference work")["kinds"] == ["conference_paper"]
              and paper(plain, "a long book")["kinds"] == ["book"]
              and paper(plain, "odd thing")["kinds"] == ["other"])
        check("Crossref offers no field", all(
            r["field_tags"] == [] for r in plain["results"]
            if r["title"] in ("Conference Work", "A Long Book", "Odd Thing")))
        check("arXiv physics prefixes mapped",
              taxonomy.arxiv_field_tags("hep-th") == ["physics"]
              and taxonomy.arxiv_field_tags("math-ph") == ["physics"]
              and taxonomy.arxiv_field_tags("stat.ML") == ["mathematics"]
              and taxonomy.arxiv_field_tags("eess.SP") == ["engineering"]
              and taxonomy.arxiv_field_tags("q-fin.PM") == ["economics"]
              and taxonomy.arxiv_field_tags("nothing") == [])

        # ---- FR-2.4: what each provider is asked
        fresh()
        every = {"year_from": 2020, "year_to": 2024,
                 "types": ["journal_article"], "min_citations": 5,
                 "open_access": True, "has_pdf": True,
                 "field": "computer_science", "language": "en",
                 "venue": "EMNLP"}
        search("graph learning", every)
        by = {c["source"]: c for c in calls}

        s2q = by["semantic_scholar"]["query"]
        check("Semantic Scholar year span",
              s2q["year"] == ["2020-2024"] and s2q["limit"] == ["50"])
        check("Semantic Scholar citations and field",
              s2q["minCitationCount"] == ["5"]
              and s2q["fieldsOfStudy"] == ["Computer Science"])
        check("Semantic Scholar publication types",
              s2q["publicationTypes"] == ["JournalArticle"])
        check("Semantic Scholar PDF flag carries no value",
              "openAccessPdf" in by["semantic_scholar"]["raw"].split("&")
              and "openAccessPdf=" not in by["semantic_scholar"]["raw"])
        check("Semantic Scholar sends no venue or language",
              "venue" not in s2q and "language" not in s2q)
        check("Semantic Scholar reports what it filtered",
              set(state(search("graph learning", every), "semantic_scholar")
                  ["filtered_at_source"])
              == {"year", "citations", "field", "type", "pdf"})

        oaf = by["openalex"]["query"]["filter"][0].split(",")
        check("OpenAlex dates",
              "from_publication_date:2020-01-01" in oaf
              and "to_publication_date:2024-12-31" in oaf)
        check("OpenAlex citations are one below the minimum",
              "cited_by_count:>4" in oaf)
        check("OpenAlex open access, language and field",
              "open_access.is_oa:true" in oaf and "language:en" in oaf
              and "primary_topic.field.id:17" in oaf)
        check("OpenAlex type token", "type:article" in oaf)
        check("OpenAlex per_page follows the filtered limit",
              by["openalex"]["query"]["per_page"] == ["50"])

        axq = by["arxiv"]["query"]["search_query"][0]
        check("arXiv adds a submitted date range",
              "AND submittedDate:[202001010000 TO 202412312359]" in axq)
        check("arXiv sends nothing else",
              "fieldsOfStudy" not in by["arxiv"]["query"]
              and "filter" not in by["arxiv"]["query"])

        crf = by["crossref"]["query"]["filter"][0]
        check("Crossref year and type filter",
              crf == "from-pub-date:2020,until-pub-date:2024,"
                     "type:journal-article")
        check("Crossref sends no filter it cannot apply",
              by["crossref"]["query"]["rows"] == ["50"]
              and "cited_by_count" not in crf
              and "language" not in crf
              and "field" not in crf
              and "open_access" not in crf)

        fresh()
        search("graph learning", {"year_from": 2020})
        by = {c["source"]: c for c in calls}
        check("open year span, from only",
              by["semantic_scholar"]["query"]["year"] == ["2020-"]
              and "from-pub-date:2020" == by["crossref"]["query"]["filter"][0]
              and "[202001010000 TO 210012312359]"
              in by["arxiv"]["query"]["search_query"][0])
        fresh()
        search("graph learning", {"year_to": 2024})
        by = {c["source"]: c for c in calls}
        check("open year span, to only",
              by["semantic_scholar"]["query"]["year"] == ["-2024"]
              and "until-pub-date:2024" == by["crossref"]["query"]["filter"][0]
              and "[199101010000 TO 202412312359]"
              in by["arxiv"]["query"]["search_query"][0])

        fresh()
        search("graph learning", {"types": ["preprint", "journal_article"]})
        by = {c["source"]: c for c in calls}
        check("a type Semantic Scholar cannot express drops the parameter",
              "publicationTypes" not in by["semantic_scholar"]["query"])
        check("OpenAlex still sends the types it knows",
              by["openalex"]["query"]["filter"][0] == "type:preprint|article")
        fresh()
        search("graph learning", {"types": ["other"]})
        by = {c["source"]: c for c in calls}
        check("choosing other sends no type filter to OpenAlex",
              "filter" not in by["openalex"]["query"])
        fresh()
        search("graph learning", {"types": ["conference_paper", "book"]})
        by = {c["source"]: c for c in calls}
        check("OpenAlex joins type tokens without repeats",
              by["openalex"]["query"]["filter"][0]
              == "type:conference-paper|article|book|book-chapter")

        # ---- Crossref type filter
        def crossref_clauses(chosen):
            fresh()
            search("graph learning", chosen)
            entry = next(c for c in calls if c["source"] == "crossref")
            raw = entry["query"].get("filter")
            return raw[0].split(",") if raw else []

        def crossref_applied(chosen):
            fresh()
            return state(search("graph learning", chosen),
                         "crossref")["filtered_at_source"]

        check("Crossref journal articles",
              crossref_clauses({"types": ["journal_article"]})
              == ["type:journal-article"])
        check("Crossref conference papers",
              crossref_clauses({"types": ["conference_paper"]})
              == ["type:proceedings-article"])
        check("Crossref preprints",
              crossref_clauses({"types": ["preprint"]})
              == ["type:posted-content"])
        check("Crossref books repeat the filter name to mean or",
              crossref_clauses({"types": ["book"]})
              == ["type:book", "type:book-chapter", "type:monograph",
                  "type:edited-book", "type:reference-book"])
        check("Crossref type sits beside the dates",
              crossref_clauses({"year_from": 2020, "year_to": 2024,
                                "types": ["journal_article"]})
              == ["from-pub-date:2020", "until-pub-date:2024",
                  "type:journal-article"])
        check("Crossref combines chosen types without repeats",
              crossref_clauses({"types": ["journal_article", "book"]})
              == ["type:journal-article", "type:book", "type:book-chapter",
                  "type:monograph", "type:edited-book",
                  "type:reference-book"])
        check("review has no Crossref equivalent, so no type is sent",
              crossref_clauses({"types": ["review"]}) == []
              and crossref_clauses({"types": ["journal_article", "review"]})
              == [])
        check("other has no Crossref equivalent either",
              crossref_clauses({"types": ["other"]}) == []
              and crossref_clauses({"types": ["book", "other"]}) == [])
        check("an untranslatable type still leaves the dates alone",
              crossref_clauses({"year_from": 2020, "types": ["review"]})
              == ["from-pub-date:2020"])
        check("Crossref reports type only when it was sent",
              crossref_applied({"types": ["journal_article"]}) == ["type"]
              and crossref_applied({"types": ["review"]}) == []
              and crossref_applied({"year_from": 2020,
                                    "types": ["book"]}) == ["year", "type"]
              and crossref_applied({"year_from": 2020}) == ["year"])
        check("without filters Crossref gets no filter parameter",
              crossref_clauses(None) == []
              and crossref_applied(None) == [])

        fresh()
        search("crossref cache", {"types": ["journal_article"]})
        calls.clear()
        search("crossref cache", {"types": ["journal_article"]})
        check("the same Crossref type choice reuses the cache",
              asked("crossref") == [])
        calls.clear()
        search("crossref cache", {"types": ["conference_paper"]})
        check("a different Crossref type choice asks again",
              len(asked("crossref")) == 1)
        calls.clear()
        search("crossref cache", {"types": ["conference_paper"],
                                  "venue": "EMNLP"})
        check("a local-only filter still reuses the Crossref reply",
              asked("crossref") == [])

        fresh()
        typed = search("graph learning", {"types": ["conference_paper"]})
        check("local filtering still applies to Crossref results",
              [r["title"] for r in typed["results"]] == ["Conference Work"])

        fresh()
        search("graph learning", {"venue": "EMNLP"})
        by = {c["source"]: c for c in calls}
        check("a local-only filter is sent to nobody",
              all("filter" not in c["query"] for c in calls
                  if c["source"] in ("openalex", "crossref"))
              and "year" not in by["semantic_scholar"]["query"])
        check("local-only filter is reported as applied nowhere",
              all(s["filtered_at_source"] == []
                  for s in search("graph learning", {"venue": "EMNLP"})["sources"]))

        fresh()
        plain_again = search("unfiltered limit")
        check("without filters each source is asked for twenty",
              {c["source"]: c["query"].get("limit", c["query"].get(
                  "per_page", c["query"].get("rows", c["query"].get(
                      "max_results"))))[0] for c in calls}
              == {"semantic_scholar": "20", "openalex": "20", "arxiv": "20",
                  "crossref": "20"}
              and plain_again["filters_active"] is False)

        # ---- BR-15: strict local filtering and its counts
        fresh()
        years = search("graph learning", {"year_from": 2022, "year_to": 2024})
        check("year filter keeps only known years in range",
              sorted(r["title"] for r in years["results"]) == sorted([
                  "Graph Learning Methods", "Ambiguous Article",
                  "Dataset Release", "Preprint On Graphs", "Conference Work",
                  "Odd Thing"]))
        check("unknown year is excluded and counted as unknown",
              hidden_for(years, "year") == (1, 3) and years["hidden"]["total"] == 4)
        check("filters_active is reported", years["filters_active"] is True)

        fresh()
        strict = search("graph learning", {
            "year_from": 2022, "year_to": 2024, "types": ["journal_article"]})
        check("type filter excludes unknown types",
              [r["title"] for r in strict["results"]] == ["Graph Learning Methods"])
        check("each hidden paper is counted once, under its first failure",
              hidden_for(strict, "year") == (1, 3)
              and hidden_for(strict, "type") == (1, 4)
              and strict["hidden"]["total"] == 9)
        check("reasons follow the fixed order",
              [r["filter"] for r in strict["hidden"]["reasons"]]
              == ["year", "type"])

        fresh()
        cited = search("graph learning", {"min_citations": 5})
        check("citations: unknown excluded, low ones not matching",
              sorted(r["title"] for r in cited["results"]) == sorted([
                  "Graph Learning Methods", "Neural Retrieval Systems",
                  "Conference Work", "A Long Book"])
              # unknown: Mystery Paper and both arXiv preprints, which
              # publish no counts. not matching: 3, 0 and 1 citations.
              and hidden_for(cited, "citations") == (3, 3))

        fresh()
        pdfs = search("graph learning", {"has_pdf": True})
        check("a missing PDF link is unknown, never a no",
              hidden_for(pdfs, "pdf") is not None
              and hidden_for(pdfs, "pdf")[1] == 0
              and hidden_for(pdfs, "pdf")[0] > 0)

        fresh()
        openish = search("graph learning", {"open_access": True})
        check("open access: unknown excluded separately from false",
              # unknown: Mystery Paper and the three Crossref records, which
              # never establish open access. not matching: Ambiguous Article.
              hidden_for(openish, "open_access") == (4, 1))

        fresh()
        venues = search("graph learning", {"venue": "emnlp"})
        check("venue matches case-insensitively inside the venue name",
              [r["title"] for r in venues["results"]] == ["Graph Learning Methods"]
              and hidden_for(venues, "venue")[0] == 1)

        fresh()
        german = search("graph learning", {"language": "de"})
        check("language filter uses the merged value",
              [r["title"] for r in german["results"]] == ["Ambiguous Article"])

        fresh()
        fielded = search("graph learning", {"field": "computer_science"})
        check("field filter matches a tag",
              sorted(r["title"] for r in fielded["results"]) == sorted([
                  "Graph Learning Methods", "Neural Retrieval Systems",
                  "Preprint On Graphs"]))

        fresh()
        nothing_left = search("graph learning", {"min_citations": 999999})
        check("everything hidden leaves an empty list with reasons",
              nothing_left["results"] == []
              and nothing_left["hidden"]["total"] == 10)

        check("screening leaves papers alone when no filter is active",
              screen([], SearchFilters())[1].total == 0)

        # ---- FR-2.1: source narrowing
        fresh()
        only_arxiv = search("graph learning", {"sources": ["arxiv"]})
        check("unselected sources are not asked", asked() == ["arxiv"])
        check("reply names only the chosen source",
              [s["source"] for s in only_arxiv["sources"]] == ["arxiv"])
        fresh()
        sources_for(["arxiv"])
        check("choosing a switched-off source is refused",
              status_of(lambda: search("graph learning",
                                       {"sources": ["crossref"]})) == 400
              and calls == [])
        check("the refusal says why",
              detail_of(lambda: search("graph learning",
                                       {"sources": ["crossref"]}))
              == "None of the chosen sources is switched on in Preferences.")
        fresh()
        narrowed = search("graph learning", {"sources": ["arxiv", "crossref"]})
        check("narrowing cannot add a switched-off source",
              asked() == ["arxiv"]
              and [s["source"] for s in narrowed["sources"]] == ["arxiv"])
        sources_for(list(ALL))

        # ---- caching
        fresh()
        search("cache test", {"year_from": 2022})
        calls.clear()
        again = search("cache test", {"year_from": 2022})
        check("same query and filters reuse the cache",
              calls == [] and all(s["cached"] for s in again["sources"]))
        calls.clear()
        local_only = search("cache test", {"year_from": 2022, "venue": "EMNLP"})
        check("adding a local-only filter still reuses the cache",
              calls == [] and all(s["cached"] for s in local_only["sources"]))
        calls.clear()
        search("cache test", {"year_from": 2023})
        check("changing a filter a source applies asks again",
              asked() == sorted(ALL))
        calls.clear()
        search("cache test")
        check("dropping filters changes the limit, so it asks again",
              asked() == sorted(ALL))
        fresh()
        search("cache test", {"year_from": 2022}, user=A)
        calls.clear()
        search("cache test", {"year_from": 2022}, user=B)
        check("cache is not shared between users", asked() == sorted(ALL))
        service.clear_user(B)
        calls.clear()
        search("cache test", {"year_from": 2022}, user=B)
        check("clear_user still empties one user's cache", asked() == sorted(ALL))
        check("run_search still works without filters",
              service.run_search(A, "plain call", ["arxiv"]).filters_active
              is False)

        # ---- FR-2.5: presets
        def make(name, filters, user=A):
            return with_db(create_preset, clerk_user_id=user,
                           payload=PresetCreate(name=name, filters=filters))

        def listing(user=A):
            return with_db(list_presets, clerk_user_id=user)

        first = make("Recent CS", {"year_from": 2022, "field": "computer_science"})
        check("preset saved", first.name == "Recent CS"
              and first.filters == {"year_from": 2022,
                                    "field": "computer_science"})
        make("alpha", {"min_citations": 5})
        check("presets are listed by name",
              [p.name for p in listing()] == ["alpha", "Recent CS"])
        check("a preset stores only what was set",
              listing()[0].filters == {"min_citations": 5})
        check("another user sees none of them", listing(B) == [])
        check("the same name in another case is refused",
              status_of(lambda: make("RECENT CS", {"min_citations": 1})) == 409)
        check("the refusal explains what to do",
              detail_of(lambda: make("recent cs", {"min_citations": 1}))
              == "You already have a preset with this name. Choose another name.")
        check("the original is never overwritten",
              listing()[1].filters == {"year_from": 2022,
                                       "field": "computer_science"})
        check("another user may reuse the name",
              make("Recent CS", {"min_citations": 2}, user=B).name == "Recent CS")

        def preset_rejected(**body):
            try:
                PresetCreate(**body)
            except ValidationError:
                return True
            return False

        check("a preset needs at least one filter",
              preset_rejected(name="Empty", filters={}))
        check("preset names are checked",
              preset_rejected(name="   ", filters={"min_citations": 1})
              and preset_rejected(name="x" * 61, filters={"min_citations": 1})
              and preset_rejected(name="a\x00b", filters={"min_citations": 1}))
        check("preset names are tidied",
              PresetCreate(name="  Two   Words ",
                           filters={"min_citations": 1}).name == "Two Words")
        check("a preset cannot carry search text",
              preset_rejected(name="Sneaky",
                              filters={"min_citations": 1, "query": "secret"}))

        for number in range(18):
            make(f"filler {number:02}", {"min_citations": number + 1})
        check("twenty presets are allowed", len(listing()) == 20)
        check("the twenty-first is refused",
              status_of(lambda: make("one too many", {"min_citations": 7})) == 409)
        check("that refusal says what to do",
              detail_of(lambda: make("one too many", {"min_citations": 7}))
              == "You can keep at most 20 presets. Delete one first.")

        doomed = listing()[0]
        with_db(delete_preset, clerk_user_id=A, preset_id=doomed.id)
        check("preset deleted", all(p.id != doomed.id for p in listing()))
        check("deleting an unknown preset is not found",
              status_of(lambda: with_db(delete_preset, clerk_user_id=A,
                                        preset_id=uuid.uuid4())) == 404)
        other = listing(B)[0]
        check("deleting someone else's preset is not found",
              status_of(lambda: with_db(delete_preset, clerk_user_id=A,
                                        preset_id=other.id)) == 404)
        check("their preset is still there", len(listing(B)) == 1)

        # ---- export
        with session.SessionLocal() as db:
            user = get_me(clerk_user_id=A, db=db)
            reply = exports.create_export(clerk_user_id=A, db=db)
        import zipfile
        with zipfile.ZipFile(exports.export_path(user.id, reply.id)) as archive:
            data = json.loads(archive.read("data.json").decode("utf-8"))
        check("export lists the agreed sections", set(data) == {
            "schema_version", "exported_at", "profile", "projects",
            "filter_presets", "papers", "analyses", "reports"})
        check("export keeps schema_version 1", data["schema_version"] == 1)
        check("export includes the presets",
              len(data["filter_presets"]) == len(listing())
              and all(set(p) == {"id", "name", "filters", "created_at"}
                      for p in data["filter_presets"]))
        check("exported presets carry their filters",
              any(p["filters"] == {"year_from": 2022,
                                   "field": "computer_science"}
                  for p in data["filter_presets"]))

        # ---- deletion
        with session.SessionLocal() as db:
            deletion.purge_records(db, A)
        with session.SessionLocal() as db:
            left = db.query(FilterPreset).count()
        check("account deletion removes that user's presets", left == 1)
        check("the other user keeps theirs", len(listing(B)) == 1)

        check("search route still takes filters",
              "filters" in str(app.openapi()["components"]["schemas"]
                               ["SearchRequest"]["properties"]))
        check("preset routes exist",
              "get" in app.openapi()["paths"].get("/api/v1/filter-presets", {})
              and "post" in app.openapi()["paths"].get(
                  "/api/v1/filter-presets", {})
              and "delete" in app.openapi()["paths"].get(
                  "/api/v1/filter-presets/{preset_id}", {}))
    finally:
        fake_vectors.delete_user = real_delete_user
        fake_cache.reachable = real_reachable
        fake_cache.delete_user_keys = real_delete_keys
        http.fetch = real_fetch
        settings.openalex_api_key, settings.semantic_scholar_api_key = real_keys
        service.reset_state()


def _rejects_top_level_sources(request_model):
    """A "sources" key beside the query must still be refused."""
    try:
        request_model(query="x", sources=["arxiv"])
    except ValidationError:
        return True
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

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
