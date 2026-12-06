"""Shapes passed around inside the search package and returned to callers."""
from dataclasses import dataclass, field
from typing import Literal

from pydantic import BaseModel

from app.search.text import author_key, title_key

SOURCE_ORDER: tuple[str, ...] = (
    "semantic_scholar",
    "openalex",
    "arxiv",
    "crossref",
)

SourceName = Literal["semantic_scholar", "openalex", "arxiv", "crossref"]
SourceState = Literal["ok", "rate_limited", "timeout", "error"]


@dataclass
class Record:
    """One paper as a single source described it."""

    source: str
    source_id: str
    position: int
    title: str
    authors: list[str] = field(default_factory=list)
    year: int | None = None
    venue: str | None = None
    type: str | None = None
    language: str | None = None
    fields: list[str] = field(default_factory=list)
    abstract: str | None = None
    doi: str | None = None
    arxiv_id: str | None = None
    citation_count: int | None = None
    open_access: bool | None = None
    pdf_url: str | None = None
    url: str | None = None
    # Scholix's own vocabulary, empty when the source did not say.
    kinds: list[str] = field(default_factory=list)
    field_tags: list[str] = field(default_factory=list)

    @property
    def title_key(self) -> str | None:
        return title_key(self.title)

    @property
    def first_author_key(self) -> str | None:
        return author_key(self.authors[0]) if self.authors else None


class SourceRef(BaseModel):
    """What one source contributed to a merged paper."""

    source: SourceName
    source_id: str
    url: str | None
    year: int | None
    citation_count: int | None


class PaperResult(BaseModel):
    id: str
    title: str
    authors: list[str]
    year: int | None
    venue: str | None
    type: str | None
    language: str | None
    fields: list[str]
    abstract: str | None
    doi: str | None
    arxiv_id: str | None
    citation_count: int | None
    citation_source: SourceName | None
    open_access: bool | None
    pdf_url: str | None
    url: str | None
    kinds: list[str] = []
    field_tags: list[str] = []
    sources: list[SourceRef]


class SourceReport(BaseModel):
    source: SourceName
    status: SourceState
    result_count: int
    cached: bool
    retry_after_seconds: int | None
    message: str | None
    # Which filters this source applied itself, before replying.
    filtered_at_source: list[str] = []


class HiddenReason(BaseModel):
    """How many papers one filter hid, and why."""

    filter: str
    unknown: int
    not_matching: int


class HiddenReport(BaseModel):
    total: int = 0
    reasons: list[HiddenReason] = []


class DecompositionReport(BaseModel):
    """What the local model was asked for, and what came of it.

    "used" means related queries were sent as well. "reduced" means the
    search ran on the original query alone, and `reason` says why.
    """

    status: Literal["off", "used", "reduced", "not_needed"] = "off"
    reason: str | None = None
    subqueries: list[str] = []
    sent_to: list[str] = []
    seconds: float = 0.0
    model: str = ""


class SearchResponse(BaseModel):
    query: str
    ranking: str
    partial: bool
    sources: list[SourceReport]
    results: list[PaperResult]
    filters_active: bool = False
    hidden: HiddenReport = HiddenReport()
    decomposition: DecompositionReport = DecompositionReport()
