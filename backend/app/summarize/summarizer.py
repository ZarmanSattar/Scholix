"""Writing one summary, from the stored parse of one paper.

The order is always the same: look in the cache and then the summaries
table, and only ask the model if neither has it. A long paper is read in
windows, the notes are merged, and the final answer is checked against the
paper before anything is stored.

Nothing here invents a field. A field the paper does not support is listed
in incomplete_fields, and a summary made from an abstract alone is
labelled as one and offered at the TLDR level only.
"""
import hashlib
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Job, PaperFile, SavedPaper
from app.papers import passages
from app.summarize import cache, chunker, prompts, provider, validator

FULL_TEXT = validator.FULL_TEXT
ABSTRACT_ONLY = validator.ABSTRACT_ONLY

LEVELS = prompts.LEVELS
DEFAULT_LEVEL = "tldr"

# The parse an abstract-only summary belongs to: there isn't one.
ABSTRACT_PARSER_VERSION = "abstract"

NOT_READY = "not_ready"
NO_SOURCE = "no_source_text"
PAPER_MISSING = "paper_missing"
BAD_LEVEL = "bad_level"
INVALID_OUTPUT = validator.INVALID_OUTPUT

MESSAGES = {
    NOT_READY: (
        "This paper has no readable text yet. Attach a PDF and let it "
        "finish being read first."
    ),
    NO_SOURCE: (
        "This paper has no stored passages, so there is nothing to "
        "summarize. Read the PDF again."
    ),
    PAPER_MISSING: "That paper is no longer saved.",
    BAD_LEVEL: "That summary level is not one this paper can have.",
    INVALID_OUTPUT: validator.INVALID_MESSAGE,
}

ABSTRACT_TLDR_ONLY = (
    "Only a TLDR can be made from an abstract. Attach the PDF for an "
    "overview or a structured summary."
)

# How many times notes may be merged before the final answer is written.
MAX_REDUCE_ROUNDS = 4

# How much of an unreadable answer is carried into a note.
NOTE_FALLBACK_CHARS = 2000
# How many of a window's own anchors to keep when the model cited none.
NOTE_FALLBACK_ANCHORS = 3


class SummaryError(Exception):
    """A clean failure, with a code and a sentence safe to show."""

    def __init__(self, code: str, retryable: bool, message: str | None = None):
        self.code = code
        self.retryable = retryable
        self.message = message or MESSAGES.get(code, MESSAGES[INVALID_OUTPUT])
        super().__init__(self.message)


@dataclass(frozen=True)
class Identity:
    """What makes this summary of this paper a particular summary."""

    mode: str
    paper_hash: str
    parser_version: str


@dataclass(frozen=True)
class Note:
    """What one window of a long paper came to, anchors included."""

    text: str
    anchors: tuple


# ------------------------------------------------------------ what is there


def mode_for(db: Session, paper: SavedPaper) -> str | None:
    """Full text, abstract only, or nothing to work from at all."""
    if paper.status == "ready" and passages.current(db, paper.id):
        return FULL_TEXT
    if (paper.abstract or "").strip():
        return ABSTRACT_ONLY
    return None


def identity(db: Session, paper: SavedPaper, mode: str) -> Identity:
    """The file and parse this summary would belong to."""
    if mode == ABSTRACT_ONLY:
        text = (paper.abstract or "").strip()
        return Identity(
            mode=mode,
            paper_hash=hashlib.sha256(text.encode("utf-8")).hexdigest(),
            parser_version=ABSTRACT_PARSER_VERSION,
        )

    record = db.execute(
        select(PaperFile).where(PaperFile.paper_id == paper.id)
    ).scalar_one_or_none()
    rows = passages.current(db, paper.id)

    paper_hash = ""
    if record is not None:
        paper_hash = record.paper_hash
    elif rows:
        paper_hash = rows[0].paper_hash

    parser_version = ""
    if rows:
        parser_version = rows[0].parser_version
    elif record is not None and record.parser_version:
        parser_version = record.parser_version

    return Identity(
        mode=mode, paper_hash=paper_hash, parser_version=parser_version
    )


# --------------------------------------------------------- asking the model


def _ask(db: Session, budget, prompt: str) -> str:
    """One call, inside whatever the job has left.

    The budget is checked before and after, so a cancel or a time limit
    lands between calls rather than part way through a paper.
    """
    remaining = None
    if budget is not None:
        budget.check(db)
        remaining = budget.remaining()

    try:
        answer = provider.generate(prompt, provider.call_timeout(remaining))
    except provider.ProviderError as error:
        raise SummaryError(
            error.code, retryable=error.retryable, message=error.message
        ) from None

    if budget is not None:
        budget.check(db)
    return answer


def _settled(
    db: Session,
    budget,
    *,
    level: str,
    mode: str,
    known: set,
    prompt_text: str,
) -> validator.Result:
    """An answer that passed the checks, after at most one repair.

    If the second answer still fails, whatever can be supported is kept
    and the rest marked incomplete. If not even that is a valid summary,
    the job fails rather than storing something unchecked.
    """
    first = _ask(db, budget, prompt_text)
    result, problems = validator.validate(
        first, level=level, mode=mode, known_anchors=known
    )
    if result is not None:
        return result

    # Exactly one more attempt, told what was wrong with the last one.
    second = _ask(
        db, budget, prompts.repair(prompt_text, first, " ".join(problems))
    )
    result, problems = validator.validate(
        second, level=level, mode=mode, known_anchors=known
    )
    if result is not None:
        return result

    kept = validator.salvage(
        second, level=level, mode=mode, known_anchors=known
    )
    if kept is None:
        raise SummaryError(
            INVALID_OUTPUT, retryable=False, message=MESSAGES[INVALID_OUTPUT]
        )
    return kept


def _note(index: int, raw: str, window_anchors: tuple) -> Note:
    """One window's notes, with its anchors kept whatever the model said."""
    payload = validator.read_json(raw)
    if not isinstance(payload, dict):
        payload = {}

    cited, _ = validator.own_anchors(
        payload.get("source_anchors"), set(window_anchors)
    )
    if not cited:
        # Never leave a window with nothing to cite it by.
        cited = list(window_anchors[:NOTE_FALLBACK_ANCHORS])

    lines = [f"NOTE {index + 1}"]
    for name in ("summary_text",) + validator.FIELDS:
        text = validator.strip_controls(payload.get(name)).strip()
        if text:
            lines.append(f"{name}: {text}")

    if len(lines) == 1:
        fallback = validator.strip_controls(raw)[:NOTE_FALLBACK_CHARS].strip()
        if fallback:
            lines.append(f"summary_text: {fallback}")

    lines.append("anchors: " + ", ".join(cited))
    return Note(text="\n".join(lines), anchors=tuple(cited))


def _joined(notes: list) -> str:
    return "\n\n".join(note.text for note in notes)


def _merged(db: Session, budget, notes: list, sections: str) -> list:
    """Fewer notes, while the notes together are over the input cap."""
    rounds = 0
    while (
        len(notes) > 1
        and chunker.estimate_tokens(_joined(notes)) > chunker.INPUT_TOKEN_CAP
        and rounds < MAX_REDUCE_ROUNDS
    ):
        grouped = chunker.groups([note.text for note in notes])
        if len(grouped) >= len(notes):
            # Grouping is not making progress; stop rather than loop.
            break

        merged: list = []
        for index, group in enumerate(grouped):
            body = "\n\n".join(notes[position].text for position in group)
            anchors = tuple(
                dict.fromkeys(
                    anchor
                    for position in group
                    for anchor in notes[position].anchors
                )
            )
            raw = _ask(db, budget, prompts.reduce(sections, body))
            merged.append(_note(index, raw, anchors))

        notes = merged
        rounds += 1

    return notes


# ------------------------------------------------------------------ the work


def build(
    db: Session,
    *,
    user_id: uuid.UUID,
    project_id: uuid.UUID,
    paper: SavedPaper,
    level: str,
    budget=None,
) -> tuple[dict, str | None]:
    """One summary, and where it came from.

    The second value is "cache" or "stored" when nothing had to be
    generated, and None when the model was asked.
    """
    if level not in LEVELS:
        raise SummaryError(BAD_LEVEL, retryable=False)

    mode = mode_for(db, paper)
    if mode is None:
        raise SummaryError(NOT_READY, retryable=False, message=MESSAGES[NOT_READY])
    if mode == ABSTRACT_ONLY and level != DEFAULT_LEVEL:
        raise SummaryError(
            BAD_LEVEL, retryable=False, message=ABSTRACT_TLDR_ONLY
        )

    marks = identity(db, paper, mode)
    provider_model = provider.provider_model()

    found, where = cache.lookup(
        db,
        user_id,
        project_id,
        paper.id,
        level,
        marks.paper_hash,
        provider_model,
        prompts.PROMPT_VERSION,
        marks.parser_version,
    )
    if found is not None:
        return found, where

    if mode == ABSTRACT_ONLY:
        result = _settled(
            db,
            budget,
            level=DEFAULT_LEVEL,
            mode=ABSTRACT_ONLY,
            known=set(),
            prompt_text=prompts.abstract_only(paper.abstract or ""),
        )
        if not result.summary_text.startswith(prompts.ABSTRACT_LABEL):
            result.summary_text = (
                f"{prompts.ABSTRACT_LABEL} {result.summary_text}"
            )
    else:
        rows = passages.current(db, paper.id)
        if not rows:
            raise SummaryError(
                NO_SOURCE, retryable=False, message=MESSAGES[NO_SOURCE]
            )

        known = passages.known_ids(db, paper.id)
        sections = chunker.sections_note(rows)

        if chunker.total_tokens(rows) <= chunker.INPUT_TOKEN_CAP:
            body = "\n".join(chunker.line(row) for row in rows)
            prompt_text = prompts.direct(level, sections, body)
        else:
            notes = [
                _note(
                    window.index,
                    _ask(db, budget, prompts.map_window(sections, window.text)),
                    window.anchors,
                )
                for window in chunker.windows(rows)
            ]
            notes = _merged(db, budget, notes, sections)
            prompt_text = prompts.combine(level, sections, _joined(notes))

        result = _settled(
            db,
            budget,
            level=level,
            mode=FULL_TEXT,
            known=known,
            prompt_text=prompt_text,
        )

    payload = {
        "paper_id": str(paper.id),
        "mode": mode,
        "level": level,
        **result.as_dict(),
        "provider": provider.name(),
        "model": provider.model(),
        "prompt_version": prompts.PROMPT_VERSION,
        "parser_version": marks.parser_version,
    }

    cache.remember(
        db,
        user_id,
        project_id,
        paper.id,
        marks.paper_hash,
        payload,
        provider_model,
    )
    return payload, None


def run(db: Session, job: Job, budget=None) -> dict:
    """What the background worker calls for a summarize job."""
    paper = db.get(SavedPaper, job.paper_id)
    if paper is None:
        raise SummaryError(PAPER_MISSING, retryable=False)

    payload, _ = build(
        db,
        user_id=job.user_id,
        project_id=job.project_id,
        paper=paper,
        level=job.level or DEFAULT_LEVEL,
        budget=budget,
    )
    return payload
