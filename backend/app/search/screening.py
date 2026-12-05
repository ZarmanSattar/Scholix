"""Applying every active filter to the merged papers.

This is the strict half of FR-2.4 and BR-15: a filter is applied here even
when a source already applied it, and a paper whose metadata does not
answer the question is excluded rather than assumed to pass. Each hidden
paper is counted once, under the first filter it failed, and separately
for "the metadata does not say" and "it says no".
"""
from app.search.filters import FILTER_ORDER, SearchFilters
from app.search.models import HiddenReason, HiddenReport, PaperResult

# What one filter decided about one paper.
PASS = "pass"
UNKNOWN = "unknown"
NOT_MATCHING = "not_matching"


def _year(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.year_from is None and filters.year_to is None:
        return PASS
    if paper.year is None:
        return UNKNOWN
    if filters.year_from is not None and paper.year < filters.year_from:
        return NOT_MATCHING
    if filters.year_to is not None and paper.year > filters.year_to:
        return NOT_MATCHING
    return PASS


def _type(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.types is None:
        return PASS
    if not paper.kinds:
        return UNKNOWN
    return PASS if set(paper.kinds) & set(filters.types) else NOT_MATCHING


def _citations(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.min_citations is None:
        return PASS
    if paper.citation_count is None:
        return UNKNOWN
    return PASS if paper.citation_count >= filters.min_citations else NOT_MATCHING


def _open_access(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.open_access is None:
        return PASS
    if paper.open_access is None:
        return UNKNOWN
    return PASS if paper.open_access is filters.open_access else NOT_MATCHING


def _pdf(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.has_pdf is None:
        return PASS
    # A paper with no PDF link has not told us there is no PDF, so a
    # missing link is always unknown and never counted as "no".
    if paper.pdf_url is None:
        return UNKNOWN
    return PASS if filters.has_pdf else NOT_MATCHING


def _field(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.field is None:
        return PASS
    if not paper.field_tags:
        return UNKNOWN
    return PASS if filters.field in paper.field_tags else NOT_MATCHING


def _venue(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.venue is None:
        return PASS
    if not paper.venue:
        return UNKNOWN
    return (
        PASS
        if filters.venue.casefold() in paper.venue.casefold()
        else NOT_MATCHING
    )


def _language(paper: PaperResult, filters: SearchFilters) -> str:
    if filters.language is None:
        return PASS
    if not paper.language:
        return UNKNOWN
    return (
        PASS
        if paper.language.strip().casefold() == filters.language
        else NOT_MATCHING
    )


_TESTS = {
    "year": _year,
    "type": _type,
    "citations": _citations,
    "open_access": _open_access,
    "pdf": _pdf,
    "field": _field,
    "venue": _venue,
    "language": _language,
}


def screen(
    papers: list[PaperResult], filters: SearchFilters | None
) -> tuple[list[PaperResult], HiddenReport]:
    """Return the papers that pass, and why the others did not."""
    if filters is None or not filters.active:
        return papers, HiddenReport(total=0, reasons=[])

    kept: list[PaperResult] = []
    tally: dict[str, dict[str, int]] = {}

    for paper in papers:
        failure = None
        for name in FILTER_ORDER:
            verdict = _TESTS[name](paper, filters)
            if verdict != PASS:
                failure = (name, verdict)
                break

        if failure is None:
            kept.append(paper)
            continue

        name, verdict = failure
        counts = tally.setdefault(name, {UNKNOWN: 0, NOT_MATCHING: 0})
        counts[verdict] += 1

    reasons = [
        HiddenReason(
            filter=name,
            unknown=tally[name][UNKNOWN],
            not_matching=tally[name][NOT_MATCHING],
        )
        for name in FILTER_ORDER
        if name in tally
    ]
    return kept, HiddenReport(
        total=len(papers) - len(kept), reasons=reasons
    )
