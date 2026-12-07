"""Choosing which passages a call is shown, and cutting them to fit.

Summaries are section-targeted. A short summary is written from the
abstract, the introduction and the conclusion; each structured field is
written from the sections that feed that field and nothing else. Section
titles vary between papers, so they are matched by keyword, case
insensitively, and the numbering in "3.2 Model Architecture" is simply
part of the string that is searched.

A numbered section arrives as its path, "Results > Model Variations", so
the heading above it is known as well as the heading itself. The path is
read from the left: the top-level heading decides when it says anything,
and only a path whose outer headings say nothing falls through to its
leaf. That is what keeps "Model Variations" with the results it reports
instead of sending it to methodology for the word "model", and what gives
"Machine Translation" a field at all.

A selection that is over the input cap is cut by whole sentences, in
proportion to each section's length, so one long section cannot crowd the
others out and no sentence is ever shown half way through.

The window and group helpers are kept for the fallback path: a paper with
no recognizable sections at all is still read straight through, mapped and
reduced, as it was before.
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
            "translation",
            "parsing",
            "variation",
            "bleu",
            "accuracy",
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
            "training",
            "setup",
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

# How the parser joins a numbered heading to the headings above it. It has
# to agree with the parser, which is the only place a path is written.
SECTION_SEPARATOR = " > "

# What a short summary is written from, when the paper has them.
BRIEF_WORDS = ("abstract", "introduction", "conclusion")

# The roles a short summary falls back to when the paper names none of the
# three sections above.
BRIEF_ROLES = ("problem", "limitations")


def estimate_tokens(text: str) -> int:
    """Four characters to a token, as agreed for the budget."""
    return len(text) // 4


def segments(section: str | None) -> list[str]:
    """A section path split into its headings, outermost first.

    A plain heading is a path of one, so everything below treats the two
    the same way.
    """
    if not section:
        return []
    return [
        piece.strip()
        for piece in section.split(SECTION_SEPARATOR)
        if piece.strip()
    ]


def _role_of_heading(heading: str) -> str | None:
    """Which field one heading supports, by the precedence above."""
    name = heading.casefold()
    for role, words in _ROLE_WORDS:
        for word in words:
            if word in name:
                return role
    return None


def role_of(section: str | None) -> str | None:
    """Which summary field a section supports, if any.

    The outermost heading of the path decides. Only when it names no
    field does the next heading down get a say, and so on to the leaf, so
    a paper that numbers its sections is read the way it is laid out.
    """
    for heading in segments(section):
        role = _role_of_heading(heading)
        if role is not None:
            return role
    return None


def is_brief(section: str | None) -> bool:
    """Whether this section is one a short summary is written from."""
    return any(
        word in heading.casefold()
        for heading in segments(section)
        for word in BRIEF_WORDS
    )


def recognized(rows: list) -> bool:
    """Whether any section in this paper feeds any field.

    A paper where this is false has no usable section headings, and is
    the only case that still falls back to reading the whole thing.
    """
    return any(role_of(row.section) is not None for row in rows)


def line(passage) -> str:
    """One sentence, with the anchor the model must cite it by."""
    return f"[{passage.passage_id}] {passage.text}"


def anchors_of(rows: list) -> list[str]:
    """The anchors of these passages, in order, once each."""
    return list(dict.fromkeys(row.passage_id for row in rows))


def body(rows: list) -> str:
    """The text of these passages, one sentence to a line."""
    return "\n".join(line(row) for row in rows)


@dataclass(frozen=True)
class Window:
    index: int
    text: str
    anchors: tuple[str, ...]
    tokens: int


def total_tokens(rows: list) -> int:
    """How long these passages are, measured the way a window is."""
    return sum(estimate_tokens(line(row)) for row in rows)


# ------------------------------------------------------------- choosing rows


def section_names(rows: list) -> list[str]:
    """The section names these passages come from, in order, once each."""
    seen: list[str] = []
    for row in rows:
        name = (row.section or "").strip()
        if name and name not in seen:
            seen.append(name)
    return seen


def by_role(rows: list) -> dict:
    """The passages that feed each field, in paper order.

    A role with no matching section is absent, never empty-but-present,
    so a caller cannot mistake "no section" for "a section with nothing
    in it".
    """
    out: dict = {}
    for row in rows:
        role = role_of(row.section)
        if role is None:
            continue
        out.setdefault(role, []).append(row)
    return out


def brief(rows: list) -> list:
    """What a TLDR or an overview is written from.

    The abstract, the introduction and the conclusion when the paper
    names them; otherwise the sections that feed the problem and the
    limitations; otherwise the whole paper, which `fit` then cuts down.
    One call either way.
    """
    chosen = [row for row in rows if is_brief(row.section)]
    if chosen:
        return chosen
    chosen = [row for row in rows if role_of(row.section) in BRIEF_ROLES]
    if chosen:
        return chosen
    return list(rows)


def _sections(rows: list) -> list[list]:
    """The passages split into runs of one section, in paper order."""
    out: list[list] = []
    current: list = []
    name = object()
    for row in rows:
        this = row.section
        if current and this != name:
            out.append(current)
            current = []
        name = this
        current.append(row)
    if current:
        out.append(current)
    return out


def fit(rows: list, cap: int | None = None) -> list:
    """Cut a selection to the cap, each section in proportion.

    Only whole sentences are kept, and every section that had anything
    keeps at least its first sentence, so a short section is never
    rounded away entirely. That floor means the result can run a little
    over the cap on a paper with very many sections, which the context
    allowance leaves room for.
    """
    if cap is None:
        cap = INPUT_TOKEN_CAP
    if not rows:
        return []

    total = total_tokens(rows)
    if total <= cap:
        return list(rows)

    kept: list = []
    for group in _sections(rows):
        share = int(cap * total_tokens(group) / total) if total else 0
        used = 0
        for row in group:
            size = estimate_tokens(line(row))
            if used and used + size > share:
                break
            used += size
            kept.append(row)
    return kept


# ------------------------------------------------------ the fallback path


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


# ----------------------------------------------------------- prompt notes


def sections_note(rows: list) -> str:
    """A line for the prompt saying which sections the paper has.

    Section names come from the parse, so the model is told what is
    actually there instead of being asked for fields the paper has no
    text for.
    """
    seen = section_names(rows)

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


def shown_note(rows: list) -> str:
    """A line naming only the sections this one call is being shown."""
    seen = section_names(rows)
    if not seen:
        return (
            "The text below is part of the paper. The parse gave it no "
            "section heading."
        )
    return (
        "The text below is taken from these sections of the paper, and "
        "from nowhere else: " + ", ".join(seen[:8]) + "."
    )
