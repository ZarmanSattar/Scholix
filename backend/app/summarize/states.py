"""Whether each stored summary is still the one a new request would use.

Shared by the summaries API and the saved papers list. It lives here, not
in either API module, because the summaries API already imports the saved
papers API.
"""
import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import SavedPaper, Summary
from app.summarize import prompts, provider, summarizer


def outdated(
    row: Summary, now: summarizer.Identity | None, provider_model: str
) -> list[str]:
    """Why this stored summary is not the one a new request would use."""
    reasons: list[str] = []
    if (
        now is None
        or row.mode != now.mode
        or row.paper_hash != now.paper_hash
    ):
        # Written from another PDF, or from the abstract before there was
        # one. Which parser read it says nothing more.
        reasons.append("paper")
    elif row.parser_version != now.parser_version:
        reasons.append("parser")
    if row.prompt_version != prompts.PROMPT_VERSION:
        reasons.append("prompt")
    if row.provider_model != provider_model:
        reasons.append("model")
    return reasons


def summary_states(
    db: Session, papers: list[SavedPaper]
) -> dict[uuid.UUID, list[tuple[str, bool]]]:
    """Per paper, (level, current) for each level it has a summary at.

    The same pick as the summaries list: per level, the current row, or
    else the newest. Levels come in prompts.LEVELS order. A paper with no
    summaries gets an empty list.
    """
    states: dict[uuid.UUID, list[tuple[str, bool]]] = {
        paper.id: [] for paper in papers
    }
    if not papers:
        return states

    rows = db.execute(
        select(Summary)
        .where(Summary.paper_id.in_(list(states)))
        .order_by(Summary.created_at.desc(), Summary.id.desc())
    ).scalars()
    by_paper: dict[uuid.UUID, list[Summary]] = {}
    for row in rows:
        by_paper.setdefault(row.paper_id, []).append(row)
    if not by_paper:
        return states

    provider_model = provider.provider_model()
    for paper in papers:
        found = by_paper.get(paper.id)
        if not found:
            continue
        now = summarizer.current_identity(db, paper)
        chosen: dict[str, bool] = {}
        for row in found:
            current = not outdated(row, now, provider_model)
            # Newest first, so only a current row may replace an earlier
            # pick.
            if row.level not in chosen or (current and not chosen[row.level]):
                chosen[row.level] = current
        states[paper.id] = [
            (level, chosen[level])
            for level in prompts.LEVELS
            if level in chosen
        ]
    return states
