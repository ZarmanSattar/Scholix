"""Building each source's request and reading its reply.

A reply that cannot be understood raises ValueError. A single unusable
record is skipped instead, so one bad entry never loses a whole source.
"""
import json
import re
import xml.etree.ElementTree as ElementTree
from urllib.parse import urlencode

from app.core.config import settings
from app.search.models import Record
from app.search.text import (
    as_https,
    clean_abstract,
    clean_arxiv_id,
    clean_doi,
    clean_int,
    clean_text,
    clean_url,
    split_identifiers,
)

USER_AGENT = "Scholix/0.1 (academic research project)"

SEMANTIC_URL = "https://api.semanticscholar.org/graph/v1/paper/search"
OPENALEX_URL = "https://api.openalex.org/works"
ARXIV_URL = "https://export.arxiv.org/api/query"
CROSSREF_URL = "https://api.crossref.org/works"

SEMANTIC_FIELDS = (
    "paperId,externalIds,url,title,abstract,authors,year,venue,"
    "citationCount,isOpenAccess,openAccessPdf,publicationTypes,fieldsOfStudy"
)

# Words with no discriminating power in an arXiv "all:" query.
ARXIV_STOPWORDS = frozenset(
    """a an and andnot are as at be by for from in is it of on or that the to
    with""".split()
)
ARXIV_MAX_WORDS = 12

ATOM = "{http://www.w3.org/2005/Atom}"
ARXIV_NS = "{http://arxiv.org/schemas/atom}"

_ARXIV_SPLIT = re.compile(r"[^0-9a-z]+")


def _base_headers() -> dict:
    return {"User-Agent": USER_AGENT}


# ----------------------------------------------------------------- requests


def _semantic_request(query: str, limit: int):
    params = {
        "query": query.replace("-", " "),
        "limit": str(limit),
        "fields": SEMANTIC_FIELDS,
    }
    headers = _base_headers()
    key = settings.semantic_scholar_api_key.get_secret_value()
    if key:
        headers["x-api-key"] = key
    return f"{SEMANTIC_URL}?{urlencode(params)}", headers


def _openalex_request(query: str, limit: int):
    params = {"search": query, "per_page": str(limit)}
    key = settings.openalex_api_key.get_secret_value()
    if key:
        params["api_key"] = key
    return f"{OPENALEX_URL}?{urlencode(params)}", _base_headers()


def arxiv_words(query: str) -> list[str]:
    """The searchable words of a query, in order, at most ARXIV_MAX_WORDS."""
    words = [w for w in _ARXIV_SPLIT.split(query.lower()) if w]
    kept = [w for w in words if w not in ARXIV_STOPWORDS]
    return kept[:ARXIV_MAX_WORDS]


def _arxiv_request(query: str, limit: int):
    words = arxiv_words(query)
    if not words:
        # Nothing worth asking for: the caller sends no request at all.
        return None
    params = {
        "search_query": " AND ".join(f"all:{word}" for word in words),
        "start": "0",
        "max_results": str(limit),
        "sortBy": "relevance",
        "sortOrder": "descending",
    }
    return f"{ARXIV_URL}?{urlencode(params)}", _base_headers()


def _crossref_request(query: str, limit: int):
    params = {"query.bibliographic": query, "rows": str(limit)}
    return f"{CROSSREF_URL}?{urlencode(params)}", _base_headers()


_REQUESTS = {
    "semantic_scholar": _semantic_request,
    "openalex": _openalex_request,
    "arxiv": _arxiv_request,
    "crossref": _crossref_request,
}


def build_request(source: str, query: str, limit: int):
    """Return (url, headers), or None when nothing should be sent."""
    builder = _REQUESTS.get(source)
    if builder is None:
        return None
    return builder(query, limit)


# ------------------------------------------------------------------ replies


def _load_json(body: bytes) -> dict:
    try:
        loaded = json.loads(body.decode("utf-8", "replace"))
    except (ValueError, UnicodeDecodeError) as error:
        raise ValueError("unreadable reply") from error
    if not isinstance(loaded, dict):
        raise ValueError("unexpected reply shape")
    return loaded


def _parse_semantic(body: bytes) -> list[Record]:
    payload = _load_json(body)
    items = payload.get("data")
    if items is None:
        # No "data" at all is only acceptable alongside "total": 0, which is
        # how this source reports an empty result. Anything else is a reply
        # we do not understand rather than a search with no matches.
        if clean_int(payload.get("total")) != 0:
            raise ValueError("unexpected reply shape")
        items = []
    if not isinstance(items, list):
        raise ValueError("unexpected reply shape")

    records: list[Record] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        paper_id = item.get("paperId")
        title = clean_text(item.get("title"))
        if not isinstance(paper_id, str) or not paper_id or not title:
            continue

        external = item.get("externalIds")
        external = external if isinstance(external, dict) else {}
        doi, doi_arxiv = split_identifiers(external.get("DOI"))
        arxiv_id = clean_arxiv_id(external.get("ArXiv")) or doi_arxiv

        authors = []
        for author in item.get("authors") or []:
            if isinstance(author, dict):
                name = clean_text(author.get("name"))
                if name:
                    authors.append(name)

        types = item.get("publicationTypes")
        kind = clean_text(types[0]) if isinstance(types, list) and types else None

        fields = [
            value
            for value in (
                clean_text(entry) for entry in (item.get("fieldsOfStudy") or [])
            )
            if value
        ]

        open_pdf = item.get("openAccessPdf")
        pdf_url = (
            clean_url(open_pdf.get("url")) if isinstance(open_pdf, dict) else None
        )
        if pdf_url:
            open_access: bool | None = True
        elif isinstance(item.get("isOpenAccess"), bool):
            open_access = item["isOpenAccess"]
        else:
            open_access = None

        records.append(
            Record(
                source="semantic_scholar",
                source_id=paper_id,
                position=len(records),
                title=title,
                authors=authors,
                year=clean_int(item.get("year")),
                venue=clean_text(item.get("venue")),
                type=kind,
                language=None,
                fields=fields,
                abstract=clean_abstract(item.get("abstract")),
                doi=doi,
                arxiv_id=arxiv_id,
                citation_count=clean_int(item.get("citationCount")),
                open_access=open_access,
                pdf_url=pdf_url,
                url=clean_url(item.get("url")),
            )
        )
    return records


def _openalex_abstract(index: object) -> str | None:
    """Rebuild the abstract from OpenAlex's inverted index."""
    if not isinstance(index, dict) or not index:
        return None
    placed: list[tuple[int, str]] = []
    for word, positions in index.items():
        if not isinstance(word, str) or not isinstance(positions, list):
            continue
        for position in positions:
            spot = clean_int(position)
            if spot is not None:
                placed.append((spot, word))
    if not placed:
        return None
    placed.sort(key=lambda pair: pair[0])
    return clean_abstract(" ".join(word for _, word in placed))


def _parse_openalex(body: bytes) -> list[Record]:
    payload = _load_json(body)
    items = payload.get("results")
    # A reply without a "results" list is unreadable, not an empty search.
    if not isinstance(items, list):
        raise ValueError("unexpected reply shape")

    records: list[Record] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        raw_id = item.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            continue
        source_id = raw_id.rstrip("/").rsplit("/", 1)[-1]
        title = clean_text(item.get("title")) or clean_text(item.get("display_name"))
        if not source_id or not title:
            continue

        doi, doi_arxiv = split_identifiers(item.get("doi"))
        ids = item.get("ids")
        ids = ids if isinstance(ids, dict) else {}
        arxiv_id = clean_arxiv_id(ids.get("arxiv")) or doi_arxiv

        authors = []
        for authorship in item.get("authorships") or []:
            if not isinstance(authorship, dict):
                continue
            author = authorship.get("author")
            if isinstance(author, dict):
                name = clean_text(author.get("display_name"))
                if name:
                    authors.append(name)

        primary = item.get("primary_location")
        primary = primary if isinstance(primary, dict) else {}
        venue_source = primary.get("source")
        venue = (
            clean_text(venue_source.get("display_name"))
            if isinstance(venue_source, dict)
            else None
        )

        topic = item.get("primary_topic")
        fields = []
        if isinstance(topic, dict) and isinstance(topic.get("field"), dict):
            name = clean_text(topic["field"].get("display_name"))
            if name:
                fields.append(name)

        access = item.get("open_access")
        open_access = None
        if isinstance(access, dict) and isinstance(access.get("is_oa"), bool):
            open_access = access["is_oa"]

        best = item.get("best_oa_location")
        pdf_url = clean_url(best.get("pdf_url")) if isinstance(best, dict) else None

        if doi:
            url = f"https://doi.org/{doi}"
        else:
            url = clean_url(primary.get("landing_page_url")) or clean_url(raw_id)

        records.append(
            Record(
                source="openalex",
                source_id=source_id,
                position=len(records),
                title=title,
                authors=authors,
                year=clean_int(item.get("publication_year")),
                venue=venue,
                type=clean_text(item.get("type")),
                language=clean_text(item.get("language")),
                fields=fields,
                abstract=_openalex_abstract(item.get("abstract_inverted_index")),
                doi=doi,
                arxiv_id=arxiv_id,
                citation_count=clean_int(item.get("cited_by_count")),
                open_access=open_access,
                pdf_url=pdf_url,
                url=url,
            )
        )
    return records


def _parse_arxiv(body: bytes) -> list[Record]:
    # Refuse anything that tries to pull in external entities. The "<!"
    # prefix is required so that a paper about "named entity recognition"
    # is not mistaken for a document type declaration.
    lowered = body.lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        raise ValueError("unreadable reply")

    try:
        root = ElementTree.fromstring(body)
    except ElementTree.ParseError as error:
        raise ValueError("unreadable reply") from error

    if root.tag != f"{ATOM}feed":
        raise ValueError("unexpected reply shape")

    records: list[Record] = []
    for entry in root.findall(f"{ATOM}entry"):
        raw_id = (entry.findtext(f"{ATOM}id") or "").strip()
        if "/api/errors" in raw_id:
            raise ValueError("the source reported an error")

        arxiv_id = clean_arxiv_id(raw_id)
        title = clean_text(entry.findtext(f"{ATOM}title"))
        if not arxiv_id or not title:
            continue

        published = (entry.findtext(f"{ATOM}published") or "").strip()
        year = clean_int(published[:4]) if len(published) >= 4 else None

        authors = []
        for author in entry.findall(f"{ATOM}author"):
            name = clean_text(author.findtext(f"{ATOM}name"))
            if name:
                authors.append(name)

        pdf_url = None
        url = None
        for link in entry.findall(f"{ATOM}link"):
            href = link.get("href")
            if link.get("title") == "pdf":
                pdf_url = as_https(href)
            elif link.get("rel") == "alternate":
                url = as_https(href)

        category = entry.find(f"{ARXIV_NS}primary_category")
        fields = []
        if category is not None:
            term = clean_text(category.get("term"))
            if term:
                fields.append(term)

        doi, _ = split_identifiers(entry.findtext(f"{ARXIV_NS}doi"))
        venue = clean_text(entry.findtext(f"{ARXIV_NS}journal_ref")) or "arXiv"

        records.append(
            Record(
                source="arxiv",
                source_id=arxiv_id,
                position=len(records),
                title=title,
                authors=authors,
                year=year,
                venue=venue,
                type="preprint",
                language=None,
                fields=fields,
                abstract=clean_abstract(entry.findtext(f"{ATOM}summary")),
                doi=doi,
                arxiv_id=arxiv_id,
                # arXiv publishes no citation counts; never invent one.
                citation_count=None,
                open_access=True,
                pdf_url=pdf_url,
                url=url,
            )
        )
    return records


def _parse_crossref(body: bytes) -> list[Record]:
    payload = _load_json(body)
    message = payload.get("message")
    # Both the envelope and its "items" list must be there; a reply missing
    # either is unreadable, not an empty search.
    if not isinstance(message, dict):
        raise ValueError("unexpected reply shape")
    items = message.get("items")
    if not isinstance(items, list):
        raise ValueError("unexpected reply shape")

    records: list[Record] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        doi, doi_arxiv = split_identifiers(item.get("DOI"))
        titles = item.get("title")
        title = (
            clean_text(titles[0]) if isinstance(titles, list) and titles else None
        )
        source_id = doi or clean_doi(item.get("DOI"))
        if not source_id or not title:
            continue

        authors = []
        for author in item.get("author") or []:
            if not isinstance(author, dict):
                continue
            parts = [
                part
                for part in (author.get("given"), author.get("family"))
                if isinstance(part, str) and part.strip()
            ]
            name = clean_text(" ".join(parts)) or clean_text(author.get("name"))
            if name:
                authors.append(name)

        year = None
        issued = item.get("issued")
        if isinstance(issued, dict):
            parts = issued.get("date-parts")
            if isinstance(parts, list) and parts and isinstance(parts[0], list):
                if parts[0]:
                    year = clean_int(parts[0][0])

        containers = item.get("container-title")
        venue = (
            clean_text(containers[0])
            if isinstance(containers, list) and containers
            else None
        )

        url = clean_url(item.get("URL")) or (
            f"https://doi.org/{doi}" if doi else None
        )

        records.append(
            Record(
                source="crossref",
                source_id=source_id,
                position=len(records),
                title=title,
                authors=authors,
                year=year,
                venue=venue,
                type=clean_text(item.get("type")),
                language=clean_text(item.get("language")),
                fields=[],
                abstract=clean_abstract(item.get("abstract")),
                doi=doi,
                arxiv_id=doi_arxiv,
                citation_count=clean_int(item.get("is-referenced-by-count")),
                # Crossref link/license entries do not establish open access.
                open_access=None,
                pdf_url=None,
                url=url,
            )
        )
    return records


_PARSERS = {
    "semantic_scholar": _parse_semantic,
    "openalex": _parse_openalex,
    "arxiv": _parse_arxiv,
    "crossref": _parse_crossref,
}


def parse_reply(source: str, body: bytes) -> list[Record]:
    parser = _PARSERS.get(source)
    if parser is None:
        raise ValueError("unknown source")
    return parser(body)
