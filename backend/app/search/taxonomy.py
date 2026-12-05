"""Turning each source's own vocabulary into Scholix's own.

Only values that genuinely correspond are mapped. Anything unrecognised
is left out rather than guessed at, so an empty list always means "this
source did not say", never "none of them".
"""

# ------------------------------------------------------------------- types

SEMANTIC_KINDS = {
    "journalarticle": "journal_article",
    "conference": "conference_paper",
    "review": "review",
    "book": "book",
    "booksection": "book",
}

OPENALEX_KINDS = {
    "conference-paper": "conference_paper",
    "preprint": "preprint",
    "review": "review",
    "book": "book",
    "book-chapter": "book",
}

# An OpenAlex "article" is only a journal or conference paper if the
# location it came from says so.
OPENALEX_ARTICLE_BY_VENUE = {
    "journal": "journal_article",
    "conference": "conference_paper",
}

CROSSREF_KINDS = {
    "journal-article": "journal_article",
    "proceedings-article": "conference_paper",
    "posted-content": "preprint",
    "book": "book",
    "book-chapter": "book",
    "monograph": "book",
    "edited-book": "book",
    "reference-book": "book",
}


def semantic_kinds(raw_types: object) -> list[str]:
    """Every publication type Semantic Scholar listed."""
    if not isinstance(raw_types, list):
        return []
    kinds: list[str] = []
    for entry in raw_types:
        if not isinstance(entry, str) or not entry.strip():
            continue
        kind = SEMANTIC_KINDS.get(entry.strip().casefold(), "other")
        if kind not in kinds:
            kinds.append(kind)
    return kinds


def openalex_kinds(raw_type: object, venue_type: object) -> list[str]:
    if not isinstance(raw_type, str) or not raw_type.strip():
        return []
    key = raw_type.strip().casefold()

    if key in OPENALEX_KINDS:
        return [OPENALEX_KINDS[key]]

    if key == "article":
        if isinstance(venue_type, str):
            kind = OPENALEX_ARTICLE_BY_VENUE.get(venue_type.strip().casefold())
            if kind is not None:
                return [kind]
        # The location does not say what kind of article it is.
        return []

    return ["other"]


def arxiv_kinds() -> list[str]:
    """Everything arXiv returns is a preprint."""
    return ["preprint"]


def crossref_kinds(raw_type: object) -> list[str]:
    if not isinstance(raw_type, str) or not raw_type.strip():
        return []
    return [CROSSREF_KINDS.get(raw_type.strip().casefold(), "other")]


# ------------------------------------------------------------------ fields

OPENALEX_FIELDS = {
    "computer science": "computer_science",
    "mathematics": "mathematics",
    "physics and astronomy": "physics",
    "engineering": "engineering",
    "medicine": "medicine",
    "biochemistry, genetics and molecular biology": "biology",
    "agricultural and biological sciences": "biology",
    "chemistry": "chemistry",
    "social sciences": "social_sciences",
    "economics, econometrics and finance": "economics",
    "psychology": "psychology",
}

SEMANTIC_FIELDS = {
    "computer science": "computer_science",
    "mathematics": "mathematics",
    "physics": "physics",
    "engineering": "engineering",
    "medicine": "medicine",
    "biology": "biology",
    "chemistry": "chemistry",
    "social sciences": "social_sciences",
    "sociology": "social_sciences",
    "political science": "social_sciences",
    "education": "social_sciences",
    "economics": "economics",
    "psychology": "psychology",
}

ARXIV_FIELDS = {
    "cs": "computer_science",
    "math": "mathematics",
    "stat": "mathematics",
    "astro-ph": "physics",
    "cond-mat": "physics",
    "gr-qc": "physics",
    "hep-ex": "physics",
    "hep-lat": "physics",
    "hep-ph": "physics",
    "hep-th": "physics",
    "math-ph": "physics",
    "nlin": "physics",
    "nucl-ex": "physics",
    "nucl-th": "physics",
    "physics": "physics",
    "quant-ph": "physics",
    "eess": "engineering",
    "q-bio": "biology",
    "econ": "economics",
    "q-fin": "economics",
}


def _tagged(names: object, table: dict[str, str]) -> list[str]:
    if not isinstance(names, list):
        return []
    tags: list[str] = []
    for entry in names:
        if not isinstance(entry, str):
            continue
        tag = table.get(" ".join(entry.split()).casefold())
        if tag is not None and tag not in tags:
            tags.append(tag)
    return tags


def openalex_field_tags(field_name: object) -> list[str]:
    return _tagged([field_name], OPENALEX_FIELDS)


def semantic_field_tags(fields_of_study: object) -> list[str]:
    return _tagged(fields_of_study, SEMANTIC_FIELDS)


def arxiv_field_tags(primary_category: object) -> list[str]:
    """The part of an arXiv category before the dot decides the field."""
    if not isinstance(primary_category, str) or not primary_category.strip():
        return []
    prefix = primary_category.strip().split(".", 1)[0].casefold()
    tag = ARXIV_FIELDS.get(prefix)
    return [tag] if tag is not None else []


def crossref_field_tags() -> list[str]:
    """Crossref does not publish a field of study."""
    return []
