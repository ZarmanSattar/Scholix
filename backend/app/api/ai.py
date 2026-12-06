"""Endpoints backed by the models on this computer.

Warming the query model, putting a page of results into relevance order,
and offering search terms the reader already owns. Every one of them is
for the signed-in caller only, and the 403 during account deletion comes
from get_me exactly as elsewhere.

Nothing here logs a query, paper text, an address or a key.
"""
import re
import unicodedata
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.ai import decompose, ranking
from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.core.config import settings
from app.db.models import Project, SavedPaper
from app.db.session import get_db

router = APIRouter(prefix="/api/v1", tags=["discovery"])

MAX_QUERY = 300
MAX_PAPERS = 400
MAX_TITLE = 1000
MAX_ABSTRACT = 20000
MAX_VENUE = 500
MAX_ID = 300

MAX_TERMS = 200
MIN_PHRASE_TITLES = 2
PROJECT_NOT_FOUND = "Project not found"

# Words that carry no meaning on their own in a title phrase.
STOPWORDS = frozenset(
    """a an and are as at be been by for from in into is it its of on or that
    the their there these this to via with without we our using toward
    towards""".split()
)

_WORDS = re.compile(r"[^0-9a-z]+")


def _plain(value: object, limit: int) -> str:
    """Tidy text with no control characters, cut to a limit."""
    if not isinstance(value, str):
        return ""
    text = "".join(
        char for char in value if unicodedata.category(char) != "Cc"
    )
    return " ".join(text.split())[:limit]


# ----------------------------------------------------------------- warm-up


class WarmUpReply(BaseModel):
    state: str
    model: str
    load_seconds: float | None


@router.post("/ai/warm-up", response_model=WarmUpReply)
def warm_up_model(
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> WarmUpReply:
    """Load the query model, so the first search is not the slow one."""
    get_me(clerk_user_id=clerk_user_id, db=db)
    db.close()

    state, seconds = decompose.warm_up(settings.qwen_model)
    return WarmUpReply(
        state=state,
        model=settings.qwen_model,
        load_seconds=None if seconds is None else round(seconds, 3),
    )


# ------------------------------------------------------------------ ranking


class RankPaper(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    title: str = ""
    abstract: str | None = None
    venue: str | None = None
    year: int | None = None

    @field_validator("id")
    @classmethod
    def _id_present(cls, value: str) -> str:
        tidy = _plain(value, MAX_ID)
        if not tidy:
            raise ValueError("id must not be blank")
        return tidy


class RankRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: Annotated[str, StringConstraints(min_length=1, max_length=MAX_QUERY)]
    papers: Annotated[list[RankPaper], Field(max_length=MAX_PAPERS)]


@router.post("/search/rank")
def rank_results(
    payload: RankRequest,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> dict:
    """Index a few of these papers, or answer with the relevance order."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    owner = str(user.id)
    db.close()

    papers = [
        {
            "id": paper.id,
            "title": _plain(paper.title, MAX_TITLE),
            "abstract": _plain(paper.abstract, MAX_ABSTRACT),
            "venue": _plain(paper.venue, MAX_VENUE),
            "year": paper.year,
        }
        for paper in payload.papers
    ]

    return ranking.rank(owner, payload.query, papers)


# -------------------------------------------------------------- suggestions


class SuggestionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_id: uuid.UUID | None = None


class SuggestionsReply(BaseModel):
    terms: list[str]


def _title_words(title: str) -> list[str]:
    return [word for word in _WORDS.sub(" ", title.casefold()).split() if word]


def phrases_in_titles(titles: list[str]) -> list[str]:
    """Two and three word phrases that appear in at least two titles."""
    counts: dict[str, set[int]] = {}
    for position, title in enumerate(titles):
        words = _title_words(title)
        for size in (2, 3):
            for start in range(len(words) - size + 1):
                run = words[start : start + size]
                # A phrase made only of filler words helps nobody.
                if all(word in STOPWORDS for word in run):
                    continue
                counts.setdefault(" ".join(run), set()).add(position)

    shared = [
        phrase
        for phrase, seen_in in counts.items()
        if len(seen_in) >= MIN_PHRASE_TITLES
    ]
    # Longer, more specific phrases first, then alphabetically so the list
    # is the same every time.
    shared.sort(key=lambda phrase: (-len(phrase.split()), phrase))
    return shared


@router.post("/suggestions", response_model=SuggestionsReply)
def suggestions(
    payload: SuggestionsRequest,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> SuggestionsReply:
    """Search terms drawn from what this reader already has.

    No model is called: these are the reader's own interests and the
    titles of papers they saved themselves.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)

    terms: list[str] = []
    seen: set[str] = set()

    def offer(value: object) -> None:
        text = _plain(value, 100)
        if not text:
            return
        key = text.casefold()
        if key in seen:
            return
        seen.add(key)
        terms.append(text)

    for interest in user.research_interests or []:
        offer(interest)

    if payload.project_id is not None:
        project = db.execute(
            select(Project).where(
                Project.id == payload.project_id,
                Project.user_id == user.id,
            )
        ).scalar_one_or_none()
        if project is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=PROJECT_NOT_FOUND
            )

        titles = list(
            db.execute(
                select(SavedPaper.title).where(
                    SavedPaper.project_id == project.id
                )
            )
            .scalars()
            .all()
        )
        for title in titles:
            offer(title)
        for phrase in phrases_in_titles(titles):
            offer(phrase)

    db.close()
    return SuggestionsReply(terms=terms[:MAX_TERMS])
