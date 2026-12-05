"""The filter shape for a search.

Filters only ever narrow a search. Nothing here records what was asked
for, and no value is invented: a filter the sources cannot apply is still
applied locally, and a paper whose metadata does not say is excluded and
reported as unknown rather than guessed at.
"""
import unicodedata
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

YEAR_MIN = 1900
YEAR_MAX = 2100
CITATIONS_MIN = 1
CITATIONS_MAX = 1_000_000
VENUE_MAX = 100

PaperKind = Literal[
    "journal_article",
    "conference_paper",
    "preprint",
    "review",
    "book",
    "other",
]

SourceName = Literal["semantic_scholar", "openalex", "arxiv", "crossref"]

FieldOfStudy = Literal[
    "computer_science",
    "mathematics",
    "physics",
    "engineering",
    "medicine",
    "biology",
    "chemistry",
    "social_sciences",
    "economics",
    "psychology",
]

LanguageCode = Literal["en", "zh", "es", "de", "fr", "pt", "ja", "ar", "ru", "ur"]

PAPER_KINDS: tuple[str, ...] = (
    "journal_article",
    "conference_paper",
    "preprint",
    "review",
    "book",
    "other",
)

FIELDS_OF_STUDY: tuple[str, ...] = (
    "computer_science",
    "mathematics",
    "physics",
    "engineering",
    "medicine",
    "biology",
    "chemistry",
    "social_sciences",
    "economics",
    "psychology",
)

LANGUAGES: tuple[str, ...] = (
    "en",
    "zh",
    "es",
    "de",
    "fr",
    "pt",
    "ja",
    "ar",
    "ru",
    "ur",
)

# The order a hidden paper is attributed in: the first filter it fails.
FILTER_ORDER: tuple[str, ...] = (
    "year",
    "type",
    "citations",
    "open_access",
    "pdf",
    "field",
    "venue",
    "language",
)

# Everything except the source choice, which only decides who is asked.
ACTIVE_FIELDS: tuple[str, ...] = (
    "year_from",
    "year_to",
    "types",
    "min_citations",
    "open_access",
    "has_pdf",
    "field",
    "venue",
    "language",
)


class SearchFilters(BaseModel):
    """What the reader asked to narrow the search to.

    Every field is optional. `sources` is special: it can only take away
    from the sources already switched on in Preferences, never add one.
    """

    model_config = ConfigDict(extra="forbid")

    year_from: Annotated[int, Field(ge=YEAR_MIN, le=YEAR_MAX)] | None = None
    year_to: Annotated[int, Field(ge=YEAR_MIN, le=YEAR_MAX)] | None = None
    types: list[PaperKind] | None = None
    sources: list[SourceName] | None = None
    min_citations: (
        Annotated[int, Field(ge=CITATIONS_MIN, le=CITATIONS_MAX)] | None
    ) = None
    open_access: bool | None = None
    has_pdf: bool | None = None
    field: FieldOfStudy | None = None
    venue: (
        Annotated[str, StringConstraints(min_length=1, max_length=VENUE_MAX)] | None
    ) = None
    language: LanguageCode | None = None

    @field_validator("types", "sources", mode="before")
    @classmethod
    def _unique_or_none(cls, value: object) -> object:
        """Drop repeats, keep the order, and treat an empty list as unset."""
        if not isinstance(value, list):
            return value
        kept: list[object] = []
        for item in value:
            if item not in kept:
                kept.append(item)
        return kept or None

    @field_validator("venue", mode="before")
    @classmethod
    def _tidy_venue(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        collapsed = " ".join(value.split())
        return collapsed or None

    @field_validator("venue")
    @classmethod
    def _venue_is_plain(cls, value: str | None) -> str | None:
        # A blank venue became None above, and this check runs for the whole
        # field, so the unset case has to pass straight through.
        if value is None:
            return value
        if any(unicodedata.category(char) == "Cc" for char in value):
            raise ValueError("venue must not contain control characters")
        return value

    @model_validator(mode="after")
    def _years_in_order(self) -> "SearchFilters":
        if (
            self.year_from is not None
            and self.year_to is not None
            and self.year_from > self.year_to
        ):
            raise ValueError("year_from must not be later than year_to")
        return self

    @property
    def active(self) -> bool:
        """True when anything other than the source choice narrows results."""
        return any(getattr(self, name) is not None for name in ACTIVE_FIELDS)

    def settings(self) -> dict:
        """Only the values that were actually set."""
        return {
            name: value
            for name, value in self.model_dump().items()
            if value is not None
        }


EMPTY_FILTERS = SearchFilters()
