"""Building each source's request and reading its reply.

A reply that cannot be understood raises ValueError. A single unusable
record is skipped instead, so one bad entry never loses a whole source.

Filters are translated only where a source genuinely supports them. What
was actually sent is reported back, so the reader can see which narrowing
happened at the source and which Scholix had to do itself.
"""
import json
import re
import xml.etree.ElementTree as ElementTree
from dataclasses import dataclass
from urllib.parse import urlencode

from app.core.config import settings
from app.search import taxonomy
from app.search.filters import SearchFilters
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

ARXIV_EARLIEST = "199101010000"
ARXIV_LATEST = "210012312359"

ATOM = "{http://www.w3.org/2005/Atom}"
ARXIV_NS = "{http://arxiv.org/schemas/atom}"

_ARXIV_SPLIT = re.compile(r"[^0-9a-z]+")

# Only these types have a Semantic Scholar equivalent; a chosen type
# without one means the whole parameter has to be left off.
SEMANTIC_TYPE_NAMES = {
    "journal_article": "JournalArticle",
    "conference_paper": "Conference",
    "review": "Review",
    "book": "Book",
}

SEMANTIC_FIELD_NAMES = {
    "computer_science": ("Computer Science",),
    "mathematics": ("Mathematics",),
    "physics": ("Physics",),
    "engineering": ("Engineering",),
    "medicine": ("Medicine",),
    "biology": ("Biology",),
    "chemistry": ("Chemistry",),
    "social_sciences": ("Sociology", "Political Science", "Education"),
    "economics": ("Economics",),
    "psychology": ("Psychology",),
}

OPENALEX_FIELD_IDS = {
    "computer_science": "17",
    "mathematics": "26",
    "physics": "31",
    "engineering": "22",
    "medicine": "27",
    "biology": "13|11",
    "chemistry": "16",
    "social_sciences": "33",
    "economics": "20",
    "psychology": "32",
}

OPENALEX_TYPE_TOKENS = {
    "journal_article": ("article",),
    "conference_paper": ("conference-paper", "article"),
    "preprint": ("preprint",),
    "review": ("review",),
    "book": ("book", "book-chapter"),
}

# Crossref repeats the filter name to mean "or", so one chosen type can
# contribute several type: clauses.
CROSSREF_TYPE_TOKENS = {
    "journal_article": ("journal-article",),
    "conference_paper": ("proceedings-article",),
    "preprint": ("posted-content",),
    "book": (
        "book",
        "book-chapter",
        "monograph",
        "edited-book",
        "reference-book",
    ),
}

# Crossref has nothing that stands for these, so choosing either means the
# type filter has to be left off entirely and applied locally instead.
CROSSREF_UNTRANSLATABLE = frozenset({"review", "other"})


@dataclass(frozen=True)
class BuiltRequest:
    """One request, plus what it says about the filters it carries."""

    url: str
    headers: dict
    # Identifies the filter values actually sent, for the reply cache.
    signature: str
    # Filter names this source applied itself.
    filtered: tuple[str, ...]


def _base_headers() -> dict:
    return {"User-Agent": USER_AGENT}


def _signature(parts: dict) -> str:
    """A stable description of the filter values that were sent."""
    if not parts:
        return ""
    return "&".join(f"{name}={parts[name]}" for name in sorted(parts))


# ----------------------------------------------------------------- requests


def _semantic_request(
    query: str, limit: int, filters: SearchFilters
) -> BuiltRequest:
    params = {
        "query": query.replace("-", " "),
        "limit": str(limit),
        "fields": SEMANTIC_FIELDS,
    }
    sent: dict[str, str] = {}
    applied: list[str] = []

    if filters.year_from is not None or filters.year_to is not None:
        if filters.year_from is not None and filters.year_to is not None:
            span = f"{filters.year_from}-{filters.year_to}"
        elif filters.year_from is not None:
            span = f"{filters.year_from}-"
        else:
            span = f"-{filters.year_to}"
        params["year"] = span
        sent["year"] = span
        applied.append("year")

    if filters.min_citations is not None:
        params["minCitationCount"] = str(filters.min_citations)
        sent["citations"] = str(filters.min_citations)
        applied.append("citations")

    if filters.field is not None:
        names = ",".join(SEMANTIC_FIELD_NAMES[filters.field])
        params["fieldsOfStudy"] = names
        sent["field"] = names
        applied.append("field")

    if filters.types is not None and all(
        kind in SEMANTIC_TYPE_NAMES for kind in filters.types
    ):
        names = ",".join(SEMANTIC_TYPE_NAMES[kind] for kind in filters.types)
        params["publicationTypes"] = names
        sent["type"] = names
        applied.append("type")

    headers = _base_headers()
    key = settings.semantic_scholar_api_key.get_secret_value()
    if key:
        headers["x-api-key"] = key

    url = f"{SEMANTIC_URL}?{urlencode(params)}"
    if filters.has_pdf is True:
        # This one is a bare flag, with no value of its own.
        url = f"{url}&openAccessPdf"
        sent["pdf"] = "1"
        applied.append("pdf")

    return BuiltRequest(url, headers, _signature(sent), tuple(applied))


def _openalex_request(
    query: str, limit: int, filters: SearchFilters
) -> BuiltRequest:
    params = {"search": query, "per_page": str(limit)}
    clauses: list[str] = []
    applied: list[str] = []

    if filters.year_from is not None:
        clauses.append(f"from_publication_date:{filters.year_from}-01-01")
    if filters.year_to is not None:
        clauses.append(f"to_publication_date:{filters.year_to}-12-31")
    if filters.year_from is not None or filters.year_to is not None:
        applied.append("year")

    if filters.types is not None and "other" not in filters.types:
        tokens: list[str] = []
        for kind in filters.types:
            for token in OPENALEX_TYPE_TOKENS.get(kind, ()):
                if token not in tokens:
                    tokens.append(token)
        if tokens:
            clauses.append(f"type:{'|'.join(tokens)}")
            applied.append("type")

    if filters.min_citations is not None:
        clauses.append(f"cited_by_count:>{filters.min_citations - 1}")
        applied.append("citations")

    if filters.open_access is True:
        clauses.append("open_access.is_oa:true")
        applied.append("open_access")

    if filters.field is not None:
        clauses.append(
            f"primary_topic.field.id:{OPENALEX_FIELD_IDS[filters.field]}"
        )
        applied.append("field")

    if filters.language is not None:
        clauses.append(f"language:{filters.language}")
        applied.append("language")

    sent: dict[str, str] = {}
    if clauses:
        joined = ",".join(clauses)
        params["filter"] = joined
        sent["filter"] = joined

    key = settings.openalex_api_key.get_secret_value()
    if key:
        params["api_key"] = key

    return BuiltRequest(
        f"{OPENALEX_URL}?{urlencode(params)}",
        _base_headers(),
        _signature(sent),
        tuple(applied),
    )


def arxiv_words(query: str) -> list[str]:
    """The searchable words of a query, in order, at most ARXIV_MAX_WORDS."""
    words = [w for w in _ARXIV_SPLIT.split(query.lower()) if w]
    kept = [w for w in words if w not in ARXIV_STOPWORDS]
    return kept[:ARXIV_MAX_WORDS]


def _arxiv_request(
    query: str, limit: int, filters: SearchFilters
) -> BuiltRequest | None:
    words = arxiv_words(query)
    if not words:
        # Nothing worth asking for: the caller sends no request at all.
        return None

    search_query = " AND ".join(f"all:{word}" for word in words)
    sent: dict[str, str] = {}
    applied: list[str] = []

    if filters.year_from is not None or filters.year_to is not None:
        start = (
            f"{filters.year_from}01010000"
            if filters.year_from is not None
            else ARXIV_EARLIEST
        )
        end = (
            f"{filters.year_to}12312359"
            if filters.year_to is not None
            else ARXIV_LATEST
        )
        span = f"[{start} TO {end}]"
        search_query = f"{search_query} AND submittedDate:{span}"
        sent["submittedDate"] = span
        applied.append("year")

    params = {
        "search_query": search_query,
        "start": "0",
        "max_results": str(limit),
        "sortBy": "relevance",
        "sortOrder": "descending",
    }
    return BuiltRequest(
        f"{ARXIV_URL}?{urlencode(params)}",
        _base_headers(),
        _signature(sent),
        tuple(applied),
    )


def _crossref_request(
    query: str, limit: int, filters: SearchFilters
) -> BuiltRequest:
    params = {"query.bibliographic": query, "rows": str(limit)}
    clauses: list[str] = []
    applied: list[str] = []

    if filters.year_from is not None:
        clauses.append(f"from-pub-date:{filters.year_from}")
    if filters.year_to is not None:
        clauses.append(f"until-pub-date:{filters.year_to}")
    if filters.year_from is not None or filters.year_to is not None:
        applied.append("year")

    if filters.types is not None and not (
        set(filters.types) & CROSSREF_UNTRANSLATABLE
    ):
        tokens: list[str] = []
        for kind in filters.types:
            for token in CROSSREF_TYPE_TOKENS.get(kind, ()):
                if token not in tokens:
                    tokens.append(token)
        if tokens:
            clauses.extend(f"type:{token}" for token in tokens)
            applied.append("type")

    sent: dict[str, str] = {}
    if clauses:
        joined = ",".join(clauses)
        params["filter"] = joined
        # The signature carries the whole clause list, so the reply cache
        # already distinguishes a different type choice.
        sent["filter"] = joined

    return BuiltRequest(
        f"{CROSSREF_URL}?{urlencode(params)}",
        _base_headers(),
        _signature(sent),
        tuple(applied),
    )


_REQUESTS = {
    "semantic_scholar": _semantic_request,
    "openalex": _openalex_request,
    "arxiv": _arxiv_request,
    "crossref": _crossref_request,
}


def build_request(
    source: str, query: str, limit: int, filters: SearchFilters | None = None
) -> BuiltRequest | None:
    """Return the request to send, or None when nothing should be sent."""
    builder = _REQUESTS.get(source)
    if builder is None:
        return None
    return builder(query, limit, filters or SearchFilters())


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
                kinds=taxonomy.semantic_kinds(item.get("publicationTypes")),
                field_tags=taxonomy.semantic_field_tags(
                    item.get("fieldsOfStudy")
                ),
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
        venue_source = venue_source if isinstance(venue_source, dict) else {}
        venue = clean_text(venue_source.get("display_name"))

        topic = item.get("primary_topic")
        field_name = None
        if isinstance(topic, dict) and isinstance(topic.get("field"), dict):
            field_name = clean_text(topic["field"].get("display_name"))
        fields = [field_name] if field_name else []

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
                kinds=taxonomy.openalex_kinds(
                    item.get("type"), venue_source.get("type")
                ),
                field_tags=taxonomy.openalex_field_tags(field_name),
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
        term = clean_text(category.get("term")) if category is not None else None
        fields = [term] if term else []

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
                kinds=taxonomy.arxiv_kinds(),
                field_tags=taxonomy.arxiv_field_tags(term),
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
                kinds=taxonomy.crossref_kinds(item.get("type")),
                field_tags=taxonomy.crossref_field_tags(),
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
