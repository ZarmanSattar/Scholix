"""Asking the local GROBID service to parse a PDF.

GROBID must be on this computer, the same rule the AI package applies to
its own services. The multipart body is built by hand so no package is
needed, and the TEI that comes back is read with the standard library.

Error messages never carry the address, the file name or the reply body.
"""
import uuid
import xml.etree.ElementTree as ElementTree
from dataclasses import dataclass, field

from app.ai.net import LocalOnlyError, require_loopback
from app.core.config import settings

TEI_NS = "{http://www.tei-c.org/ns/1.0}"

PARSER_NAME = "grobid"
PARSER_RELEASE = "0.8.0"
# Bumped whenever this adapter changes what a passage looks like, because
# it is part of every cache key and every stored summary.
PARSER_VERSION = f"{PARSER_NAME}-{PARSER_RELEASE}-s2"

# GROBID is slow on a big paper; the caller also enforces a job limit.
DEFAULT_TIMEOUT_SECONDS = 300.0
MAX_TEI_BYTES = 64 * 1024 * 1024

# GROBID names only the leaf heading of a passage, so "Machine Translation"
# arrives with no sign that it sits under "Results". The numbering on the
# heading is the only hierarchy the TEI carries, so a numbered heading is
# stored as its whole path, parents first, joined by this separator. The
# summarizer reads the path from the left, which is how a leaf like "Model
# Variations" is routed to results instead of to methodology.
SECTION_SEPARATOR = " > "
# A path is a section name like any other and must fit the same column, so
# an absurd heading or a very deep chain is cut rather than stored whole.
MAX_SECTION_CHARS = 300
MAX_SECTION_DEPTH = 8

PARSER_UNAVAILABLE = "parser_unavailable"
PARSER_REFUSED = "parser_refused"
PARSER_UNREADABLE = "parser_unreadable"
PARSER_NO_TEXT = "parser_no_text"

MESSAGES = {
    PARSER_UNAVAILABLE: (
        "The PDF parser is not running, so this paper could not be read. "
        "Start it and try again."
    ),
    PARSER_REFUSED: "The PDF parser could not handle this file.",
    PARSER_UNREADABLE: (
        "The PDF parser's reply could not be understood. Try another copy "
        "of this PDF."
    ),
    PARSER_NO_TEXT: (
        "No main text was found in this PDF. It may be a scan or only "
        "images. Try another copy, such as the arXiv or publisher PDF."
    ),
}


class ParserError(RuntimeError):
    """A parse that did not happen, with a code the caller can report."""

    def __init__(self, code: str, retryable: bool):
        super().__init__(MESSAGES.get(code, MESSAGES[PARSER_UNREADABLE]))
        self.code = code
        self.retryable = retryable
        self.message = MESSAGES.get(code, MESSAGES[PARSER_UNREADABLE])


@dataclass
class Sentence:
    text: str
    page: int | None
    coords: list[dict] = field(default_factory=list)


@dataclass
class Section:
    name: str | None
    sentences: list[Sentence] = field(default_factory=list)


def _base() -> str:
    url = str(settings.grobid_url).rstrip("/")
    require_loopback(url)
    return url


def parse_coords(raw: object) -> tuple[int | None, list[dict]]:
    """Read a TEI coords attribute into boxes.

    The attribute is a list of "page,x,y,w,h" groups separated by
    semicolons, because one sentence can run over several lines and even
    over a page break. The first box decides the page shown to a reader.
    """
    if not isinstance(raw, str) or not raw.strip():
        return None, []

    boxes: list[dict] = []
    for group in raw.split(";"):
        parts = [piece.strip() for piece in group.split(",")]
        if len(parts) < 5:
            continue
        try:
            page = int(float(parts[0]))
            x, y, w, h = (float(parts[1]), float(parts[2]),
                          float(parts[3]), float(parts[4]))
        except (TypeError, ValueError):
            continue
        boxes.append({"page": page, "x": x, "y": y, "w": w, "h": h})

    page = boxes[0]["page"] if boxes else None
    return page, boxes


def heading_number(raw: object) -> tuple[int, ...] | None:
    """The parts of a heading's n attribute, when it is a plain number.

    "6" gives (6,) and "3.2.1" gives (3, 2, 1). A trailing dot is ignored,
    because GROBID writes both "6.1" and "6.1.". Anything that is not a
    dotted run of ASCII digits -- a letter, a roman numeral, an empty
    attribute, no attribute at all -- is not numbering, and its heading is
    left exactly as it reads.
    """
    if not isinstance(raw, str):
        return None
    text = raw.strip().rstrip(".")
    if not text:
        return None

    numbers: list[int] = []
    for piece in text.split("."):
        piece = piece.strip()
        if not piece.isascii() or not piece.isdigit():
            return None
        numbers.append(int(piece))

    if not numbers or len(numbers) > MAX_SECTION_DEPTH:
        return None
    return tuple(numbers)


def _is_parent(outer: tuple[int, ...], inner: tuple[int, ...]) -> bool:
    """Whether one heading number encloses another: 6 encloses 6.1."""
    return len(outer) < len(inner) and inner[: len(outer)] == outer


def _section_path(parents: list[str], title: str) -> str:
    """One heading written as its path, parents first.

    A path that will not fit keeps its first segment and its leaf, which
    are the two the summarizer actually routes on, and is cut flat only if
    even that is too long.
    """
    names = [*parents, title]
    path = SECTION_SEPARATOR.join(names)
    if len(path) <= MAX_SECTION_CHARS:
        return path

    if len(names) > 2:
        path = SECTION_SEPARATOR.join((names[0], names[-1]))
        if len(path) <= MAX_SECTION_CHARS:
            return path

    return path[:MAX_SECTION_CHARS].rstrip()


def _sentence_text(node: ElementTree.Element) -> str:
    """All of a sentence's words, including those around inline refs."""
    return " ".join("".join(node.itertext()).split())


def read_tei(body: bytes) -> list[Section]:
    """Turn GROBID's TEI into sections of sentences."""
    lowered = body[:4096].lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        raise ParserError(PARSER_UNREADABLE, retryable=False)

    try:
        root = ElementTree.fromstring(body)
    except ElementTree.ParseError:
        raise ParserError(PARSER_UNREADABLE, retryable=False) from None

    if not root.tag.endswith("TEI"):
        raise ParserError(PARSER_UNREADABLE, retryable=False)

    body_node = root.find(f".//{TEI_NS}text/{TEI_NS}body")
    if body_node is None:
        raise ParserError(PARSER_UNREADABLE, retryable=False)

    sections: list[Section] = []
    # The numbered headings still open above the one being read, nearest
    # last. A heading without usable numbering does not join it, so it
    # neither gains a path nor disturbs the chain around it.
    open_heads: list[tuple[tuple[int, ...], str]] = []

    for div in body_node.findall(f"{TEI_NS}div"):
        head = div.find(f"{TEI_NS}head")
        name = None
        if head is not None:
            title = " ".join("".join(head.itertext()).split())
            number = heading_number(head.get("n")) if title else None
            if number is not None:
                while open_heads and not _is_parent(open_heads[-1][0], number):
                    open_heads.pop()
                name = _section_path([n for _, n in open_heads], title)
                open_heads.append((number, title))
            else:
                name = title or None

        sentences: list[Sentence] = []
        for paragraph in div.findall(f"{TEI_NS}p"):
            found = paragraph.findall(f"{TEI_NS}s")
            if found:
                for node in found:
                    text = _sentence_text(node)
                    if not text:
                        continue
                    page, boxes = parse_coords(node.get("coords"))
                    sentences.append(Sentence(text=text, page=page, coords=boxes))
                continue
            # Sentence segmentation was not applied to this paragraph.
            text = " ".join("".join(paragraph.itertext()).split())
            if text:
                page, boxes = parse_coords(paragraph.get("coords"))
                sentences.append(Sentence(text=text, page=page, coords=boxes))

        if sentences:
            sections.append(Section(name=name, sentences=sentences))

    if not sections:
        raise ParserError(PARSER_NO_TEXT, retryable=False)
    return sections


def _multipart(data: bytes) -> tuple[bytes, str]:
    """Build the upload body by hand, with a boundary and three parts."""
    boundary = f"----scholix{uuid.uuid4().hex}"
    marker = f"--{boundary}".encode()
    pieces: list[bytes] = []

    pieces.append(marker)
    pieces.append(
        b'Content-Disposition: form-data; name="input"; '
        b'filename="paper.pdf"'
    )
    pieces.append(b"Content-Type: application/pdf")
    pieces.append(b"")
    pieces.append(data)

    for name, value in (("teiCoordinates", "s"), ("segmentSentences", "1")):
        pieces.append(marker)
        pieces.append(
            f'Content-Disposition: form-data; name="{name}"'.encode()
        )
        pieces.append(b"")
        pieces.append(value.encode())

    pieces.append(f"--{boundary}--".encode())
    pieces.append(b"")
    return b"\r\n".join(pieces), boundary


def available() -> bool:
    """Whether the parser answers, for the status endpoint."""
    import urllib.error
    import urllib.request

    try:
        base = _base()
    except LocalOnlyError:
        return False

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"{base}/api/isalive", timeout=3.0) as reply:
            return int(reply.status) == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


def parse_pdf(
    data: bytes, timeout: float = DEFAULT_TIMEOUT_SECONDS
) -> list[Section]:
    """Send one PDF and read the sections back."""
    import urllib.error
    import urllib.request

    try:
        base = _base()
    except LocalOnlyError:
        # A parser that is not on this computer is treated as missing.
        raise ParserError(PARSER_UNAVAILABLE, retryable=True) from None

    payload, boundary = _multipart(data)
    request = urllib.request.Request(
        f"{base}/api/processFulltextDocument",
        data=payload,
        method="POST",
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Accept": "application/xml",
        },
    )

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as reply:
            status = int(reply.status)
            body = reply.read(MAX_TEI_BYTES)
    except urllib.error.HTTPError as error:
        # The parser answered, but not with a parse.
        code = PARSER_UNAVAILABLE if error.code >= 500 else PARSER_REFUSED
        raise ParserError(code, retryable=error.code >= 500) from None
    except TimeoutError:
        raise ParserError(PARSER_UNAVAILABLE, retryable=True) from None
    except (urllib.error.URLError, OSError):
        raise ParserError(PARSER_UNAVAILABLE, retryable=True) from None

    if status != 200 or not body:
        raise ParserError(PARSER_REFUSED, retryable=False)

    return read_tei(body)
