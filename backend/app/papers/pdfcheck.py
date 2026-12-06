"""Deciding whether an uploaded file is a PDF Scholix can work with.

Every refusal carries a short code and a sentence a reader can act on.
Nothing here reports the file name the browser sent.
"""
import io
from dataclasses import dataclass

from pypdf import PdfReader
from pypdf.errors import PyPdfError

from app.core.config import settings

PDF_MAGIC = b"%PDF-"

# How many pages are inspected for extractable text. A digitally native
# paper has text on its first pages; a scan has none anywhere.
TEXT_PROBE_PAGES = 5
# Below this many characters across the probed pages, the file is treated
# as images only.
MIN_TEXT_CHARS = 200

NOT_A_PDF = "not_a_pdf"
TOO_LARGE = "too_large"
TOO_MANY_PAGES = "too_many_pages"
ENCRYPTED = "encrypted"
NO_TEXT = "no_text"
UNREADABLE = "unreadable"

MESSAGES = {
    NOT_A_PDF: "That file is not a PDF.",
    TOO_LARGE: "That PDF is larger than the {limit} MB limit.",
    TOO_MANY_PAGES: "That PDF has more than {limit} pages.",
    ENCRYPTED: (
        "That PDF is password protected, so its text cannot be read."
    ),
    NO_TEXT: (
        "That PDF has no text to extract, so it looks like a scan. "
        "A digitally native PDF is needed."
    ),
    UNREADABLE: "That PDF could not be read.",
}


@dataclass(frozen=True)
class Verdict:
    ok: bool
    pages: int = 0
    reason: str | None = None
    message: str | None = None


def _refuse(reason: str, **values) -> Verdict:
    return Verdict(
        ok=False, reason=reason, message=MESSAGES[reason].format(**values)
    )


def inspect(data: bytes) -> Verdict:
    """Check one uploaded file, without storing anything."""
    if not data or not data.startswith(PDF_MAGIC):
        return _refuse(NOT_A_PDF)

    limit_mb = int(settings.max_pdf_mb)
    if len(data) > limit_mb * 1024 * 1024:
        return _refuse(TOO_LARGE, limit=limit_mb)

    try:
        reader = PdfReader(io.BytesIO(data))
    except (PyPdfError, ValueError, OSError):
        return _refuse(UNREADABLE)

    if getattr(reader, "is_encrypted", False):
        return _refuse(ENCRYPTED)

    try:
        pages = len(reader.pages)
    except (PyPdfError, ValueError, OSError):
        return _refuse(UNREADABLE)

    if pages <= 0:
        return _refuse(UNREADABLE)

    page_limit = int(settings.max_pdf_pages)
    if pages > page_limit:
        return _refuse(TOO_MANY_PAGES, limit=page_limit)

    found = 0
    try:
        for page in reader.pages[:TEXT_PROBE_PAGES]:
            text = page.extract_text() or ""
            found += len("".join(text.split()))
            if found >= MIN_TEXT_CHARS:
                break
    except (PyPdfError, ValueError, OSError, KeyError):
        return _refuse(UNREADABLE)

    if found < MIN_TEXT_CHARS:
        return _refuse(NO_TEXT)

    return Verdict(ok=True, pages=pages)
