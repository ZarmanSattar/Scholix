"""Cutting a parsed paper into pieces a model with 8192 context can read.

A window is built from whole sentences, never part of one, and each line
carries its own anchor so the model can cite what it used. Length is
estimated rather than tokenized: four characters to a token, which is
close enough to keep well inside the allowance and costs nothing.
"""
from dataclasses import dataclass

# The model is asked for 8192 of context in total; at most 6000 of that is
# ever filled with input, leaving room for the answer.
CONTEXT_TOKENS = 8192
INPUT_TOKEN_CAP = 6000

WINDOW_TOKENS = 800
OVERLAP_TOKENS = 100

ROLES = ("problem", "methodology", "results", "limitations")

# Which section names feed which field. The first match wins, so the more
# specific wording comes first.
_ROLE_WORDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "limitations",
        (
            "limitation",
            "threats to validity",
            "future work",
            "conclusion",
            "discussion",
        ),
    ),
    (
        "results",
        (
            "result",
            "evaluation",
            "experiment",
            "finding",
            "performance",
            "ablation",
        ),
    ),
    (
        "methodology",
        (
            "method",
            "approach",
            "materials",
            "experimental setup",
            "implementation",
            "architecture",
            "dataset",
            "procedure",
            "model",
        ),
    ),
    (
        "problem",
        (
            "abstract",
            "introduction",
            "background",
            "motivation",
            "related work",
            "overview",
        ),
    ),
)


def estimate_tokens(text: str) -> int:
    """Four characters to a token, as agreed for the budget."""
    return len(text) // 4


def role_of(section: str | None) -> str | None:
    """Which summary field a section name supports, if any."""
    if not section:
        return None
    name = section.casefold()
    for role, words in _ROLE_WORDS:
        for word in words:
            if word in name:
                return role
    return None


def line(passage) -> str:
    """One sentence, with the anchor the model must cite it by."""
    return f"[{passage.passage_id}] {passage.text}"


@dataclass(frozen=True)
class Window:
    index: int
    text: str
    anchors: tuple[str, ...]
    tokens: int


def total_tokens(rows: list) -> int:
    """How long the whole paper is, measured the way a window is."""
    return sum(estimate_tokens(line(row)) for row in rows)


def windows(rows: list) -> list[Window]:
    """Windows of about 800 tokens, overlapping by about 100.

    A sentence is never split: a single sentence longer than a window
    simply becomes a window of its own.
    """
    lines = [line(row) for row in rows]
    sizes = [estimate_tokens(text) for text in lines]
    anchors = [row.passage_id for row in rows]

    built: list[Window] = []
    start = 0
    while start < len(lines):
        total = 0
        end = start
        while end < len(lines):
            if end > start and total + sizes[end] > WINDOW_TOKENS:
                break
            total += sizes[end]
            end += 1

        built.append(
            Window(
                index=len(built),
                text="\n".join(lines[start:end]),
                anchors=tuple(anchors[start:end]),
                tokens=total,
            )
        )

        if end >= len(lines):
            break

        # Step back over the trailing sentences that fit in the overlap.
        back = end
        carried = 0
        while back > start + 1 and carried + sizes[back - 1] <= OVERLAP_TOKENS:
            carried += sizes[back - 1]
            back -= 1
        # back is always past start, so the next window moves forward.
        start = back

    return built


def groups(texts: list[str], cap: int | None = None) -> list[list[int]]:
    """Group indexes so each group's estimate stays inside the cap.

    Used when the notes from a long paper are themselves too long to
    combine in one call. The cap is read when the call is made, not when
    this module was imported.
    """
    if cap is None:
        cap = INPUT_TOKEN_CAP
    out: list[list[int]] = []
    current: list[int] = []
    total = 0
    for index, text in enumerate(texts):
        size = estimate_tokens(text)
        if current and total + size > cap:
            out.append(current)
            current = []
            total = 0
        current.append(index)
        total += size
    if current:
        out.append(current)
    return out


def sections_note(rows: list) -> str:
    """A line for the prompt saying which sections the paper has.

    Section names come from the parse, so the model is told what is
    actually there instead of being asked for fields the paper has no
    text for.
    """
    seen: list[str] = []
    for row in rows:
        name = (row.section or "").strip()
        if name and name not in seen:
            seen.append(name)

    found: list[str] = []
    for role in ROLES:
        names = [name for name in seen if role_of(name) == role]
        if names:
            found.append(f"{role}: {', '.join(names[:6])}")

    if not found:
        return (
            "The parse found no section headings, so take every field from "
            "the text itself and leave out anything it does not support."
        )
    return (
        "The parse found these sections, and which field each one feeds:\n"
        + "\n".join(f"- {entry}" for entry in found)
        + "\nA field with no section here is very likely unsupported: "
        "leave it out rather than guessing."
    )
