"""Cleaning helpers for values that arrive from external sources.

Everything here is defensive: a value that cannot be trusted becomes None
rather than being passed on or guessed at.
"""
import html
import re
import unicodedata
from urllib.parse import urlsplit

ABSTRACT_LIMIT = 5000

# A tag is "<" followed by a letter or "/", so "p < 0.05" survives.
_TAG = re.compile(r"<(?=[A-Za-z/])[^>]*>")
_WHITESPACE = re.compile(r"\s+")
_VERSION = re.compile(r"v\d+$")
_NOT_WORD = re.compile(r"[^0-9a-z]+")

_DOI_PREFIXES = (
    "https://doi.org/",
    "http://doi.org/",
    "https://dx.doi.org/",
    "http://dx.doi.org/",
    "doi.org/",
    "doi:",
)

ARXIV_DOI_PREFIX = "10.48550/arxiv."


def clean_text(value: object) -> str | None:
    """Strip markup, decode entities, strip again, collapse whitespace."""
    if not isinstance(value, str):
        return None
    text = _TAG.sub(" ", value)
    text = html.unescape(text)
    text = _TAG.sub(" ", text)
    text = _WHITESPACE.sub(" ", text).strip()
    return text or None


def clean_abstract(value: object) -> str | None:
    text = clean_text(value)
    if text is None:
        return None
    return text[:ABSTRACT_LIMIT]


def clean_url(value: object) -> str | None:
    """Keep only http(s) addresses that name a host."""
    if not isinstance(value, str):
        return None
    candidate = value.strip()
    if not candidate:
        return None
    parts = urlsplit(candidate)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    return candidate


def as_https(value: object) -> str | None:
    """Same as clean_url, but upgrade a plain http address."""
    cleaned = clean_url(value)
    if cleaned is None:
        return None
    if cleaned.lower().startswith("http://"):
        cleaned = "https://" + cleaned[len("http://") :]
    return cleaned


def clean_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().lstrip("-").isdigit():
        return int(value.strip())
    return None


def clean_doi(value: object) -> str | None:
    """Lowercase bare DOI, or None if it does not look like one."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    lowered = text.lower()
    for prefix in _DOI_PREFIXES:
        if lowered.startswith(prefix):
            lowered = lowered[len(prefix) :]
            break
    lowered = lowered.strip()
    if not lowered.startswith("10."):
        return None
    return lowered


def clean_arxiv_id(value: object) -> str | None:
    """Bare arXiv id without a version suffix.

    Handles plain ids, "arXiv:" prefixes, abs/pdf links and the older
    "hep-ex/0307015" style.
    """
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if text.lower().startswith("arxiv:"):
        text = text[len("arxiv:") :]
    if "://" in text:
        path = urlsplit(text).path
        for marker in ("/abs/", "/pdf/"):
            if marker in path:
                text = path.split(marker, 1)[1]
                break
        else:
            text = path.lstrip("/")
    text = text.strip()
    if text.lower().endswith(".pdf"):
        text = text[: -len(".pdf")]
    text = _VERSION.sub("", text.strip())
    return text or None


def split_identifiers(raw_doi: object) -> tuple[str | None, str | None]:
    """Return (publisher DOI, arXiv id).

    A 10.48550/arxiv.X DOI is an arXiv id, not a publisher DOI.
    """
    doi = clean_doi(raw_doi)
    if doi is None:
        return None, None
    if doi.startswith(ARXIV_DOI_PREFIX):
        return None, clean_arxiv_id(doi[len(ARXIV_DOI_PREFIX) :])
    return doi, None


def fold(value: str) -> str:
    """Casefold and drop accents."""
    decomposed = unicodedata.normalize("NFKD", value)
    stripped = "".join(c for c in decomposed if not unicodedata.combining(c))
    return stripped.casefold()


def title_key(title: object) -> str | None:
    """Normalised title for duplicate detection."""
    if not isinstance(title, str) or not title.strip():
        return None
    key = _NOT_WORD.sub(" ", fold(title)).strip()
    return key or None


def author_key(name: object) -> str | None:
    """Family name plus first initial, so "M. Lopez" matches "Lopez, Maria"."""
    if not isinstance(name, str) or not name.strip():
        return None

    text = fold(name).strip()
    if "," in text:
        family_part, _, given_part = text.partition(",")
    else:
        tokens = [t for t in _NOT_WORD.sub(" ", text).split() if t]
        if not tokens:
            return None
        if len(tokens) == 1:
            return tokens[0]
        family_part, given_part = tokens[-1], " ".join(tokens[:-1])

    family_tokens = [t for t in _NOT_WORD.sub(" ", family_part).split() if t]
    given_tokens = [t for t in _NOT_WORD.sub(" ", given_part).split() if t]
    if not family_tokens:
        return None

    family = " ".join(family_tokens)
    if not given_tokens:
        return family
    return f"{family} {given_tokens[0][0]}"
