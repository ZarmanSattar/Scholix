"""Checking what the model sent back before anyone is shown it.

Three things are checked: the shape, that every anchor belongs to this
paper, and that a problem or a methodology is backed by at least one
anchor. Anything outside the shape is dropped rather than passed on.

A field the paper did not support is listed in incomplete_fields. Nothing
is ever filled in to make an answer look complete.
"""
import json
import unicodedata
from dataclasses import dataclass, field

FIELDS = ("problem", "methodology", "results", "limitations")
# What a full text structured summary cannot be valid without.
REQUIRED_FIELDS = ("problem", "methodology")

FULL_TEXT = "full_text"
ABSTRACT_ONLY = "abstract_only"

INVALID_OUTPUT = "invalid_output"

MAX_SUMMARY_CHARS = 20000
MAX_FIELD_CHARS = 8000
MAX_ANCHORS = 60

# Said to the reader when an answer could not be made valid.
INVALID_MESSAGE = (
    "The model's answer could not be checked against the paper, so no "
    "summary was stored. Try again."
)


@dataclass
class Result:
    summary_text: str
    problem: str | None = None
    methodology: str | None = None
    results: str | None = None
    limitations: str | None = None
    incomplete_fields: list[str] = field(default_factory=list)
    source_anchors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "summary_text": self.summary_text,
            "problem": self.problem,
            "methodology": self.methodology,
            "results": self.results,
            "limitations": self.limitations,
            "incomplete_fields": list(self.incomplete_fields),
            "source_anchors": list(self.source_anchors),
        }


def strip_controls(value: object) -> str:
    """Plain text: no control characters, no runaway whitespace."""
    if not isinstance(value, str):
        return ""
    kept = "".join(
        char
        for char in value
        if char in ("\n", "\t") or unicodedata.category(char) != "Cc"
    )
    lines = [" ".join(piece.split()) for piece in kept.split("\n")]
    return "\n".join(lines).strip()


def read_json(raw: object) -> object | None:
    """The model's answer as an object, however it wrapped it.

    A plain JSON object is the usual case; a fenced or chatty answer is
    recovered by taking the outermost braces. Anything else is refused.
    """
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except ValueError:
        pass
    opened = text.find("{")
    closed = text.rfind("}")
    if opened == -1 or closed <= opened:
        return None
    try:
        return json.loads(text[opened : closed + 1])
    except ValueError:
        return None


def own_anchors(raw: object, known: set[str], limit: int = MAX_ANCHORS):
    """Split the anchors into the ones this paper owns and the rest."""
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, list):
        return [], []

    mine: list[str] = []
    foreign: list[str] = []
    for entry in raw[:limit]:
        if not isinstance(entry, str):
            continue
        anchor = entry.strip().strip("[]").strip()
        if not anchor:
            continue
        if anchor in known:
            if anchor not in mine:
                mine.append(anchor)
        elif anchor not in foreign:
            foreign.append(anchor)
    return mine, foreign


def _fields(payload: dict) -> dict:
    out: dict = {}
    for name in FIELDS:
        text = strip_controls(payload.get(name))[:MAX_FIELD_CHARS].strip()
        out[name] = text or None
    return out


def validate(
    raw: object,
    *,
    level: str,
    mode: str,
    known_anchors: set[str],
) -> tuple[Result | None, list[str]]:
    """The answer, or the reasons it was refused.

    The reasons name fields and anchors only, so they are safe to send
    straight back to the model in a repair prompt.
    """
    payload = read_json(raw)
    if not isinstance(payload, dict):
        return None, ["The answer was not a JSON object."]

    problems: list[str] = []

    summary = strip_controls(payload.get("summary_text"))[:MAX_SUMMARY_CHARS]
    summary = summary.strip()
    if not summary:
        problems.append("summary_text was empty.")

    given = payload.get("source_anchors")
    if given is not None and not isinstance(given, (list, str)):
        problems.append("source_anchors must be a list of anchors.")
        anchors: list[str] = []
    else:
        anchors, foreign = own_anchors(given, known_anchors)
        if foreign:
            problems.append(
                "These anchors do not belong to this paper: "
                + ", ".join(foreign[:8])
                + ". Use only anchors that appear in the paper text."
            )

    values = _fields(payload)

    if mode == ABSTRACT_ONLY:
        # There is no full text, so none of the four can be supported.
        values = {name: None for name in FIELDS}
        anchors = []
    else:
        populated = [
            name for name in REQUIRED_FIELDS if values[name] is not None
        ]
        if populated and not anchors:
            problems.append(
                "A populated "
                + " and ".join(populated)
                + " needs at least one anchor in source_anchors."
            )
        if level == "structured":
            for name in REQUIRED_FIELDS:
                if values[name] is None:
                    problems.append(
                        f"{name} was empty, and a structured summary of a "
                        "full text cannot leave it out."
                    )

    if problems:
        return None, problems

    incomplete = [name for name in FIELDS if values[name] is None]
    return (
        Result(
            summary_text=summary,
            problem=values["problem"],
            methodology=values["methodology"],
            results=values["results"],
            limitations=values["limitations"],
            incomplete_fields=incomplete,
            source_anchors=anchors,
        ),
        [],
    )


def salvage(
    raw: object,
    *,
    level: str,
    mode: str,
    known_anchors: set[str],
) -> Result | None:
    """What can be kept after the one repair attempt also failed.

    Anchors that do not belong to this paper are dropped, and a field that
    cannot be supported is marked incomplete instead of being shown. If
    what is left is not a valid summary, nothing is returned and the job
    fails with invalid_output.
    """
    payload = read_json(raw)
    if not isinstance(payload, dict):
        return None

    summary = strip_controls(payload.get("summary_text"))[:MAX_SUMMARY_CHARS]
    summary = summary.strip()
    if not summary:
        return None

    anchors, _ = own_anchors(payload.get("source_anchors"), known_anchors)
    values = _fields(payload)

    if mode == ABSTRACT_ONLY:
        values = {name: None for name in FIELDS}
        anchors = []
    elif not anchors:
        # Nothing left to support them with, so they cannot be shown.
        for name in REQUIRED_FIELDS:
            values[name] = None

    if mode == FULL_TEXT and level == "structured":
        if any(values[name] is None for name in REQUIRED_FIELDS):
            return None

    incomplete = [name for name in FIELDS if values[name] is None]
    return Result(
        summary_text=summary,
        problem=values["problem"],
        methodology=values["methodology"],
        results=values["results"],
        limitations=values["limitations"],
        incomplete_fields=incomplete,
        source_anchors=anchors,
    )
