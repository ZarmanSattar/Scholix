"""Writing one summary, from the stored parse of one paper.

The order is always the same: look in the cache and then the summaries
table, and only ask the model if neither has it.

What is asked for depends on the level, and on nothing else:

* a TLDR or an overview is ONE call over the abstract, the introduction and
  the conclusion, cut to the input allowance by whole sentences;
* a structured summary is one small call per field, each shown only the
  sections that feed that field, and then one tiny call that writes the
  summary from those answers;
* a paper with no recognizable section headings at all, and only such a
  paper, is still read straight through, mapped and reduced as before, and
  says so in its summary.

Nothing here invents a field. A field with no matching section is marked
incomplete and is never filled from somewhere else in the paper. A field's
anchors can only be passages that field's own call was shown, and only the
ones the model actually cited; when it cited none, the first sentences of
what it was shown stand in, so a claim always points at text a reader can
open.
"""
import hashlib
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Job, PaperFile, Passage, SavedPaper
from app.papers import passages
from app.summarize import cache, chunker, prompts, provider, validator

FULL_TEXT = validator.FULL_TEXT
ABSTRACT_ONLY = validator.ABSTRACT_ONLY

LEVELS = prompts.LEVELS
DEFAULT_LEVEL = "tldr"
BRIEF_LEVELS = ("tldr", "overview")
STRUCTURED = "structured"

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

# How many anchors one summary may carry. A short summary points at a
# handful of sentences; a structured one has four fields to support.
ANCHOR_CAPS = {"tldr": 6, "overview": 6, "structured": 10}

# How many of a field's own passages stand in when the model cited none.
FIELD_ANCHOR_FALLBACK = 2

# How many times notes may be merged before the final answer is written.
MAX_REDUCE_ROUNDS = 4

# How much of an unreadable answer is carried into a note.
NOTE_FALLBACK_CHARS = 2000
# How many of a window's own anchors to keep when the model cited none.
NOTE_FALLBACK_ANCHORS = 3

NOT_JSON = "The answer was not a JSON object."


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


def current_identity(db: Session, paper: SavedPaper) -> Identity | None:
    """What a summary asked for now would belong to, or nothing.

    The same answer as identity(db, paper, mode_for(db, paper)), from one
    passage instead of all of them: every passage in use comes from the
    same parse.
    """
    if paper.status == "ready":
        first = db.execute(
            select(Passage.paper_hash, Passage.parser_version)
            .where(
                Passage.paper_id == paper.id,
                Passage.superseded.is_(False),
            )
            .order_by(Passage.ordinal)
            .limit(1)
        ).first()
        if first is not None:
            record = db.execute(
                select(PaperFile).where(PaperFile.paper_id == paper.id)
            ).scalar_one_or_none()
            return Identity(
                mode=FULL_TEXT,
                paper_hash=(
                    first.paper_hash if record is None else record.paper_hash
                ),
                parser_version=first.parser_version,
            )

    if (paper.abstract or "").strip():
        return identity(db, paper, ABSTRACT_ONLY)
    return None


# --------------------------------------------------------- asking the model


def _guard(db: Session, budget):
    """What a provider may call while it is waiting on an allowance.

    It raises if the job has been cancelled or has run out of time, and
    otherwise says how many seconds the job has left. Without a budget
    there is nothing to check and nothing to report.
    """
    if budget is None:
        return None

    def check() -> float:
        budget.check(db)
        return budget.remaining()

    return check


def _ask(db: Session, budget, prompt: str, kind: str) -> str:
    """One call, inside whatever the job has left.

    The budget is checked before and after, so a cancel or a time limit
    lands between calls rather than part way through a paper, and the
    guard lets a provider that has to wait check it in between as well.
    """
    remaining = None
    if budget is not None:
        budget.check(db)
        remaining = budget.remaining()

    try:
        answer = provider.generate(
            prompt,
            provider.call_timeout(remaining),
            kind,
            _guard(db, budget),
        )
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
    kind: str,
) -> validator.Result:
    """An answer that passed the checks, after at most one repair.

    If the second answer still fails, whatever can be supported is kept
    and the rest marked incomplete. If not even that is a valid summary,
    the job fails rather than storing something unchecked.
    """
    first = _ask(db, budget, prompt_text, kind)
    result, problems = validator.validate(
        first, level=level, mode=mode, known_anchors=known
    )
    if result is not None:
        return result

    # Exactly one more attempt, told what was wrong with the last one.
    second = _ask(
        db,
        budget,
        prompts.repair(prompt_text, first, " ".join(problems)),
        kind,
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


# ------------------------------------------------- a TLDR or an overview


def _brief(db: Session, budget, level: str, rows: list) -> validator.Result:
    """One call over the abstract, the introduction and the conclusion.

    The four fields belong to a structured summary, so they are cleared
    here whatever the model volunteered: three sections are not grounds
    for stating a paper's methodology.
    """
    kind = provider.CALL_TLDR if level == "tldr" else provider.CALL_OVERVIEW
    shown = chunker.fit(chunker.brief(rows), provider.input_cap(kind))
    allowed = set(chunker.anchors_of(shown))

    result = _settled(
        db,
        budget,
        level=level,
        mode=FULL_TEXT,
        known=allowed,
        prompt_text=prompts.brief(
            level, chunker.shown_note(shown), chunker.body(shown)
        ),
        kind=kind,
    )

    for field in validator.FIELDS:
        setattr(result, field, None)
    result.incomplete_fields = list(validator.FIELDS)
    result.source_anchors = result.source_anchors[:ANCHOR_CAPS[level]]
    return result


# --------------------------------------------------- a structured summary


def _read_field(raw: str, allowed: set) -> tuple[str | None, list]:
    """One field answer: its text, and the anchors it may keep.

    An anchor this call was not shown is dropped, exactly as an anchor
    from another paper always was.
    """
    payload = validator.read_json(raw)
    if not isinstance(payload, dict):
        return None, []

    text = validator.strip_controls(payload.get("summary_text")).strip()
    text = text[: validator.MAX_FIELD_CHARS].strip()
    if not text:
        return None, []

    cited, _foreign = validator.own_anchors(
        payload.get("source_anchors"), allowed
    )
    return text, cited


def _field(
    db: Session, budget, role: str, rows: list
) -> tuple[str | None, list]:
    """One field, from its own sections and from nothing else."""
    shown = chunker.fit(rows, provider.input_cap(provider.CALL_FIELD))
    if not shown:
        return None, []

    order = chunker.anchors_of(shown)
    allowed = set(order)
    prompt_text = prompts.field(
        role, chunker.shown_note(shown), chunker.body(shown)
    )

    raw = _ask(db, budget, prompt_text, provider.CALL_FIELD)
    text, cited = _read_field(raw, allowed)

    if text is None and not isinstance(validator.read_json(raw), dict):
        # Unreadable rather than unsupported: one repair, as everywhere.
        raw = _ask(
            db,
            budget,
            prompts.repair(prompt_text, raw, NOT_JSON),
            provider.CALL_FIELD,
        )
        text, cited = _read_field(raw, allowed)

    if text is None:
        return None, []

    if not cited:
        cited = order[:FIELD_ANCHOR_FALLBACK]

    if role in validator.REQUIRED_FIELDS and not cited:
        # The old rule stands: these two are never shown unsupported.
        return None, []

    return text, cited


def _final_summary(db: Session, budget, supported: list) -> str:
    """The one tiny call that writes the summary from the field answers.

    Its answer is a convenience, not evidence: if it comes back unusable
    the field answers themselves are joined instead, which says nothing
    the fields did not already say.
    """
    findings = "\n".join(f"{role}: {text}" for role, text in supported)
    raw = _ask(db, budget, prompts.final(findings), provider.CALL_FINAL)

    payload = validator.read_json(raw)
    text = ""
    if isinstance(payload, dict):
        text = validator.strip_controls(payload.get("summary_text")).strip()

    if not text:
        text = " ".join(answer for _role, answer in supported)

    return text[: validator.MAX_SUMMARY_CHARS].strip()


def _shared_anchors(cited: dict, cap: int) -> list:
    """The anchors a structured summary keeps, shared between its fields.

    The fields take turns, one anchor each, until the cap is reached, so
    the first fields cannot use it all up and leave the last ones with
    nothing to open. An anchor another field already took is passed over
    for that field's next one. The turns only decide what is kept: the
    list itself comes back in field order, each field's anchors in the
    order the model cited them.
    """
    waiting = {
        role: iter(cited[role]) for role in validator.FIELDS if cited.get(role)
    }
    kept: dict = {role: [] for role in waiting}
    taken: set = set()

    while waiting and len(taken) < cap:
        for role in list(waiting):
            if len(taken) >= cap:
                break
            anchor = next((a for a in waiting[role] if a not in taken), None)
            if anchor is None:
                del waiting[role]
                continue
            taken.add(anchor)
            kept[role].append(anchor)

    return [anchor for own in kept.values() for anchor in own]


def _structured(db: Session, budget, rows: list) -> validator.Result:
    """Up to four small calls, one per field, then one to write it up."""
    buckets = chunker.by_role(rows)

    values: dict = {}
    anchors: dict = {}

    for role in validator.FIELDS:
        own = buckets.get(role)
        if not own:
            # No section feeds this field, so it stays unsupported. It is
            # never taken from another part of the paper.
            values[role] = None
            continue

        text, cited = _field(db, budget, role, own)
        values[role] = text
        if text is None:
            continue
        anchors[role] = list(dict.fromkeys(cited))

    supported = [
        (role, values[role]) for role in validator.FIELDS if values[role]
    ]
    if not supported:
        raise SummaryError(
            INVALID_OUTPUT, retryable=False, message=MESSAGES[INVALID_OUTPUT]
        )

    summary_text = _final_summary(db, budget, supported)
    if not summary_text:
        raise SummaryError(
            INVALID_OUTPUT, retryable=False, message=MESSAGES[INVALID_OUTPUT]
        )

    return validator.Result(
        summary_text=summary_text,
        problem=values["problem"],
        methodology=values["methodology"],
        results=values["results"],
        limitations=values["limitations"],
        incomplete_fields=[
            role for role in validator.FIELDS if values[role] is None
        ],
        source_anchors=_shared_anchors(anchors, ANCHOR_CAPS[STRUCTURED]),
    )


# ---------------------------------------- the fallback: no sections at all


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
            raw = _ask(
                db,
                budget,
                prompts.reduce(sections, body),
                provider.CALL_REDUCE,
            )
            merged.append(_note(index, raw, anchors))

        notes = merged
        rounds += 1

    return notes


def _whole_paper(
    db: Session, budget, level: str, rows: list, known: set
) -> validator.Result:
    """The old path, for a paper the parse found no headings in."""
    sections = chunker.sections_note(rows)

    if chunker.total_tokens(rows) <= provider.input_cap(provider.CALL_COMBINE):
        prompt_text = prompts.direct(level, sections, chunker.body(rows))
    else:
        notes = [
            _note(
                window.index,
                _ask(
                    db,
                    budget,
                    prompts.map_window(sections, window.text),
                    provider.CALL_MAP,
                ),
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
        kind=provider.CALL_COMBINE,
    )
    result.source_anchors = result.source_anchors[: ANCHOR_CAPS[level]]

    # Said plainly, because this summary was not targeted at sections.
    if not result.summary_text.startswith(prompts.NO_SECTIONS_LABEL):
        result.summary_text = (
            f"{prompts.NO_SECTIONS_LABEL} {result.summary_text}"
        )
    return result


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
            kind=provider.CALL_ABSTRACT,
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

        if not chunker.recognized(rows):
            result = _whole_paper(
                db, budget, level, rows, passages.known_ids(db, paper.id)
            )
        elif level == STRUCTURED:
            result = _structured(db, budget, rows)
        else:
            result = _brief(db, budget, level, rows)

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
