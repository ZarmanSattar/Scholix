"""Reading and asking for the summaries of one saved paper.

Every read and write goes through the caller's own project, and a paper
that belongs to someone else is reported exactly like one that does not
exist. Nothing is generated in a request: a summary that is not already
stored or cached is queued for the background worker, so a slow model
never holds a request open.
"""
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.api.saved_papers import _own_paper, _own_project
from app.core.auth import get_current_clerk_user_id
from app.db.models import Passage, Summary
from app.db.session import get_db
from app.papers import jobs as queue
from app.summarize import (
    cache,
    chunker,
    prompts,
    provider,
    summarizer,
    validator,
)

router = APIRouter(prefix="/api/v1/projects", tags=["summaries"])

JOB_ACTIVE = (
    "This paper is already being worked on. Wait for it to finish, or "
    "cancel it first."
)


class AnchorDetail(BaseModel):
    """Where one source anchor sits in the paper, for labelling it."""

    id: str
    # The full section path, and the last heading of it.
    section: str | None = None
    heading: str | None = None
    page: int | None = None
    # Which of the four fields the section supports. Structured full text
    # summaries only.
    field: str | None = None


class SummaryOut(BaseModel):
    """One summary as it is stored and cached, plus what is worked out."""

    model_config = ConfigDict(extra="ignore")

    paper_id: uuid.UUID
    mode: str
    level: str
    summary_text: str
    problem: str | None = None
    methodology: str | None = None
    results: str | None = None
    limitations: str | None = None
    incomplete_fields: list = []
    source_anchors: list = []
    # One entry per anchor, in the same order. Worked out for each reply
    # and never stored or cached.
    anchor_details: list[AnchorDetail] = []
    provider: str
    model: str
    prompt_version: str
    parser_version: str
    # Whether this one is kept in the database, rather than only cached.
    stored: bool = False
    # Whether asking again now would give this same summary, and if not,
    # why not: "paper", "parser", "prompt" and "model", in that order.
    # Worked out for each reply and never stored or cached.
    current: bool = True
    outdated: list[str] = []


class SummaryRequest(BaseModel):
    """Which summary is wanted, and whether to write it again."""

    model_config = ConfigDict(extra="forbid")

    level: Literal["tldr", "overview", "structured"]
    force: bool = False


class SummaryAnswer(BaseModel):
    """Either the summary itself, or the work queued to write it."""

    level: str
    mode: str
    cached: bool
    summary: SummaryOut | None = None
    job_id: uuid.UUID | None = None
    job_state: str | None = None


def _detail(anchor: object, row, with_field: bool) -> AnchorDetail:
    """One anchor's place in the paper, or only its id if it has none."""
    if row is None:
        return AnchorDetail(id=str(anchor))
    headings = chunker.segments(row.section)
    role = chunker.role_of(row.section) if with_field else None
    return AnchorDetail(
        id=row.passage_id,
        section=row.section,
        heading=headings[-1] if headings else None,
        page=row.page,
        field=role if role in validator.FIELDS else None,
    )


def _as_out(
    db: Session, paper_id: uuid.UUID, payloads: list[dict], stored: bool
) -> list[SummaryOut]:
    """Summaries of one paper as the API sends them.

    They are taken together so that one query finds every passage. It only
    looks inside this paper, so an anchor can never resolve to another
    paper's text, and superseded passages count: they are kept so that
    older anchors still resolve.
    """
    entries = [SummaryOut.model_validate(payload) for payload in payloads]

    wanted = {
        anchor
        for entry in entries
        for anchor in entry.source_anchors
        if isinstance(anchor, str)
    }
    found = {}
    if wanted:
        rows = db.execute(
            select(Passage.passage_id, Passage.section, Passage.page).where(
                Passage.paper_id == paper_id,
                Passage.passage_id.in_(wanted),
            )
        ).all()
        found = {row.passage_id: row for row in rows}

    for entry in entries:
        with_field = (
            entry.level == "structured" and entry.mode == validator.FULL_TEXT
        )
        entry.stored = stored
        entry.anchor_details = [
            _detail(
                anchor,
                found.get(anchor) if isinstance(anchor, str) else None,
                with_field,
            )
            for anchor in entry.source_anchors
        ]
    return entries


def _outdated(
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


@router.get(
    "/{project_id}/papers/{paper_id}/summaries",
    response_model=list[SummaryOut],
)
def list_summaries(
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> list[SummaryOut]:
    """One summary per level: the current one, or else the newest.

    A summary that is no longer current says why.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    project = _own_project(db, user.id, project_id)
    paper = _own_paper(db, project.id, paper_id)

    now = summarizer.current_identity(db, paper)
    provider_model = provider.provider_model()
    rows = db.execute(
        select(Summary)
        .where(Summary.paper_id == paper.id)
        .order_by(Summary.created_at.desc(), Summary.id.desc())
    ).scalars()

    chosen: dict[str, tuple[Summary, list[str]]] = {}
    for row in rows:
        reasons = _outdated(row, now, provider_model)
        # Newest first, so only a current row may replace an earlier pick.
        if row.level not in chosen or (chosen[row.level][1] and not reasons):
            chosen[row.level] = (row, reasons)

    picked = [chosen[level] for level in prompts.LEVELS if level in chosen]
    out = _as_out(
        db, paper.id, [cache.payload_of(row) for row, _ in picked], stored=True
    )
    for entry, (_, reasons) in zip(out, picked):
        entry.current = not reasons
        entry.outdated = reasons
    return out


@router.post(
    "/{project_id}/papers/{paper_id}/summaries",
    response_model=SummaryAnswer,
    status_code=status.HTTP_202_ACCEPTED,
)
def request_summary(
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    payload: SummaryRequest,
    response: Response,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> SummaryAnswer:
    """Give back the summary if it exists, or queue the work to write it."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    project = _own_project(db, user.id, project_id)
    paper = _own_paper(db, project.id, paper_id)

    mode = summarizer.mode_for(db, paper)
    if mode is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=summarizer.MESSAGES[summarizer.NOT_READY],
        )
    if mode == summarizer.ABSTRACT_ONLY and payload.level != "tldr":
        # An abstract supports a labelled TLDR and nothing more.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=summarizer.ABSTRACT_TLDR_ONLY,
        )

    if not payload.force:
        marks = summarizer.identity(db, paper, mode)
        found, _ = cache.lookup(
            db,
            user.id,
            project.id,
            paper.id,
            payload.level,
            marks.paper_hash,
            provider.provider_model(),
            prompts.PROMPT_VERSION,
            marks.parser_version,
        )
        if found is not None:
            response.status_code = status.HTTP_200_OK
            return SummaryAnswer(
                level=payload.level,
                mode=mode,
                cached=True,
                summary=_as_out(db, paper.id, [found], stored=True)[0],
            )

    busy = queue.active_job(db, paper.id)
    if busy is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=JOB_ACTIVE
        )

    job = queue.enqueue(
        db,
        user.id,
        project.id,
        paper.id,
        queue.SUMMARIZE,
        level=payload.level,
    )

    return SummaryAnswer(
        level=payload.level,
        mode=mode,
        cached=False,
        job_id=job.id,
        job_state=job.state,
    )
