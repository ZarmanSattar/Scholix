"""Saving papers from a search into a project.

Nothing is saved without an explicit request (BR-3), and saving the same
paper twice leaves one entry. Every read and write goes through the
caller's own project row, so one reader can never see or change another's
saved papers (FR-SYS-5).

Metadata is never invented: a value the sources did not give stays null.
Over-long text and lists are cut rather than refused, so any real search
result can be saved.
"""
import hashlib
import unicodedata
import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.me import get_me
from app.core.auth import get_current_clerk_user_id
from app.db.models import Project, SavedPaper
from app.db.session import get_db
from app.search.text import (
    author_key,
    clean_arxiv_id,
    clean_int,
    clean_text,
    clean_url,
    split_identifiers,
    title_key,
)

router = APIRouter(prefix="/api/v1/projects", tags=["papers"])

# One message for both "does not exist" and "belongs to someone else", so a
# caller cannot probe for other users' ids.
PROJECT_NOT_FOUND = "Project not found"
PAPER_NOT_FOUND = "Saved paper not found"

MAX_PAPERS_PER_PROJECT = 500
TOO_MANY = (
    "This project already has 500 saved papers. Remove one first."
)

SOURCE_NAMES = ("semantic_scholar", "openalex", "arxiv", "crossref")
SourceName = Literal["semantic_scholar", "openalex", "arxiv", "crossref"]

# Generous caps: a real search result always fits, and anything longer is
# cut rather than refused.
MAX_TITLE = 1000
MAX_ABSTRACT = 20000
MAX_AUTHORS = 1000
MAX_AUTHOR = 300
MAX_VENUE = 500
MAX_TYPE = 100
MAX_LANGUAGE = 50
MAX_CITATION_SOURCE = 50
MAX_DOI = 300
MAX_ARXIV = 100
MAX_URL = 2000
MAX_TAGS = 100
MAX_TAG = 200
MAX_SOURCES = 50
MAX_SOURCE_ID = 300

MAX_DEDUP_KEY = 180

YEAR_FLOOR = 1000
YEAR_CEILING = 2200
CITATIONS_CEILING = 10_000_000


def _plain(value: object, limit: int) -> str | None:
    """Tidy text, drop control characters, then cut to `limit`."""
    text = clean_text(value)
    if text is None:
        return None
    text = "".join(
        char for char in text if unicodedata.category(char) != "Cc"
    )
    text = text.strip()
    if not text:
        return None
    return text[:limit]


def _ranged(value: object, low: int, high: int) -> int | None:
    """A number inside a sane range, or nothing."""
    number = clean_int(value)
    if number is None or number < low or number > high:
        return None
    return number


def _link(value: object) -> str | None:
    """Keep only an http or https address, free of control characters."""
    candidate = clean_url(value)
    if candidate is None:
        return None
    candidate = "".join(
        char for char in candidate if unicodedata.category(char) != "Cc"
    )
    candidate = candidate.strip()
    return candidate[:MAX_URL] if candidate else None


def _tags(value: object, limit: int, each: int) -> list[str]:
    if not isinstance(value, list):
        return []
    kept: list[str] = []
    for entry in value[:limit]:
        tidy = _plain(entry, each)
        if tidy is not None and tidy not in kept:
            kept.append(tidy)
    return kept


class SourceRefIn(BaseModel):
    """Where one source said it found the paper."""

    model_config = ConfigDict(extra="ignore")

    source: SourceName
    source_id: str
    url: str | None = None
    year: int | None = None
    citation_count: int | None = None

    @field_validator("source_id")
    @classmethod
    def _id_present(cls, value: str) -> str:
        tidy = _plain(value, MAX_SOURCE_ID)
        if tidy is None:
            raise ValueError("source_id must not be blank")
        return tidy


class PaperIn(BaseModel):
    """A search result, as the browser sends it back to be saved.

    Unknown keys, including the search result's own `id`, are ignored: the
    server decides a saved paper's identity for itself.
    """

    model_config = ConfigDict(extra="ignore")

    title: str
    authors: list[str] = Field(default_factory=list)
    year: int | None = None
    venue: str | None = None
    type: str | None = None
    language: str | None = None
    fields: list[str] = Field(default_factory=list)
    abstract: str | None = None
    doi: str | None = None
    arxiv_id: str | None = None
    citation_count: int | None = None
    citation_source: str | None = None
    open_access: bool | None = None
    pdf_url: str | None = None
    url: str | None = None
    kinds: list[str] = Field(default_factory=list)
    field_tags: list[str] = Field(default_factory=list)
    sources: Annotated[list[SourceRefIn], Field(min_length=1)]

    @field_validator("title")
    @classmethod
    def _title_present(cls, value: str) -> str:
        tidy = _plain(value, MAX_TITLE)
        if tidy is None:
            raise ValueError("title must not be blank")
        return tidy

    def stored(self) -> dict:
        """The columns to write, with every value already made safe."""
        doi, doi_arxiv = split_identifiers(self.doi)
        arxiv_id = clean_arxiv_id(self.arxiv_id) or doi_arxiv

        authors = []
        for name in self.authors[:MAX_AUTHORS]:
            tidy = _plain(name, MAX_AUTHOR)
            if tidy is not None:
                authors.append(tidy)

        sources = []
        for entry in self.sources[:MAX_SOURCES]:
            sources.append({
                "source": entry.source,
                "source_id": entry.source_id,
                "url": _link(entry.url),
                "year": _ranged(entry.year, YEAR_FLOOR, YEAR_CEILING),
                "citation_count": _ranged(
                    entry.citation_count, 0, CITATIONS_CEILING
                ),
            })

        citation_count = _ranged(self.citation_count, 0, CITATIONS_CEILING)
        citation_source = (
            self.citation_source
            if self.citation_source in SOURCE_NAMES
            else None
        )

        return {
            "title": self.title,
            "authors": authors,
            "year": _ranged(self.year, YEAR_FLOOR, YEAR_CEILING),
            "venue": _plain(self.venue, MAX_VENUE),
            "type": _plain(self.type, MAX_TYPE),
            "language": _plain(self.language, MAX_LANGUAGE),
            "abstract": _plain(self.abstract, MAX_ABSTRACT),
            "doi": doi[:MAX_DOI] if doi else None,
            "arxiv_id": arxiv_id[:MAX_ARXIV] if arxiv_id else None,
            "citation_count": citation_count,
            # Only name a source for the count when there is a count.
            "citation_source": (
                citation_source if citation_count is not None else None
            ),
            "open_access": self.open_access,
            "pdf_url": _link(self.pdf_url),
            "url": _link(self.url),
            "fields": _tags(self.fields, MAX_TAGS, MAX_TAG),
            "kinds": _tags(self.kinds, MAX_TAGS, MAX_TAG),
            "field_tags": _tags(self.field_tags, MAX_TAGS, MAX_TAG),
            "sources": sources,
        }


class SourceRefOut(BaseModel):
    source: str
    source_id: str
    url: str | None = None
    year: int | None = None
    citation_count: int | None = None


class SavedPaperOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    project_id: uuid.UUID
    title: str
    authors: list
    year: int | None
    venue: str | None
    type: str | None
    language: str | None
    fields: list
    abstract: str | None
    doi: str | None
    arxiv_id: str | None
    citation_count: int | None
    citation_source: str | None
    open_access: bool | None
    pdf_url: str | None
    url: str | None
    kinds: list
    field_tags: list
    sources: list
    status: str
    created_at: datetime


# ---------------------------------------------------------------- identity


def _source_pairs(sources: object) -> set[tuple[str, str]]:
    pairs: set[tuple[str, str]] = set()
    if not isinstance(sources, list):
        return pairs
    for entry in sources:
        if isinstance(entry, dict):
            source = entry.get("source")
            source_id = entry.get("source_id")
            if isinstance(source, str) and isinstance(source_id, str):
                pairs.add((source, source_id))
    return pairs


def _description(record: dict) -> tuple[str, int, str] | None:
    """Normalised title, year and first author, when all three are known."""
    key = title_key(record.get("title"))
    year = record.get("year")
    authors = record.get("authors") or []
    first = author_key(authors[0]) if authors else None
    if key is None or year is None or first is None:
        return None
    return (key, year, first)


def same_paper(left: dict, right: dict) -> bool:
    """Whether two records describe the same paper.

    Two records that both carry a publisher DOI and disagree about it are
    never the same, whatever else they share.
    """
    left_doi, right_doi = left.get("doi"), right.get("doi")
    if left_doi and right_doi:
        return left_doi == right_doi

    left_arxiv, right_arxiv = left.get("arxiv_id"), right.get("arxiv_id")
    if left_arxiv and right_arxiv and left_arxiv == right_arxiv:
        return True

    if _source_pairs(left.get("sources")) & _source_pairs(right.get("sources")):
        return True

    left_described = _description(left)
    if left_described is not None and left_described == _description(right):
        return True

    return False


def dedup_key(record: dict) -> str:
    """The identifier this paper is recognised by inside one project."""
    doi = record.get("doi")
    if doi:
        return _fit("doi", doi)

    arxiv_id = record.get("arxiv_id")
    if arxiv_id:
        return _fit("arxiv", arxiv_id)

    pairs = record.get("sources") or []
    if isinstance(pairs, list) and pairs and isinstance(pairs[0], dict):
        source = pairs[0].get("source")
        source_id = pairs[0].get("source_id")
        if isinstance(source, str) and isinstance(source_id, str):
            return _fit("src", f"{source}:{source_id}")

    described = _description(record)
    if described is not None:
        return _fit("tya", f"{described[0]}|{described[1]}|{described[2]}")

    # Nothing identifying at all: fall back to the title alone.
    return _fit("title", title_key(record.get("title")) or record["title"])


def _fit(prefix: str, value: str) -> str:
    """Keep a key short enough to store, without losing its meaning."""
    key = f"{prefix}:{value}"
    if len(key) <= MAX_DEDUP_KEY:
        return key
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()
    return f"{prefix}:h:{digest}"


def _as_record(row: SavedPaper) -> dict:
    return {
        "title": row.title,
        "authors": row.authors,
        "year": row.year,
        "doi": row.doi,
        "arxiv_id": row.arxiv_id,
        "sources": row.sources,
    }


# ------------------------------------------------------------------- routes


def _own_project(
    db: Session, user_id: uuid.UUID, project_id: uuid.UUID, lock: bool = False
) -> Project:
    """The caller's project, or a 404 that reveals nothing."""
    statement = select(Project).where(
        Project.id == project_id, Project.user_id == user_id
    )
    if lock:
        # Hold the project while checking and inserting, so two saves
        # arriving together cannot both decide the paper is new.
        statement = statement.with_for_update()

    project = db.execute(statement).scalar_one_or_none()
    if project is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=PROJECT_NOT_FOUND
        )
    return project


@router.get("/{project_id}/papers", response_model=list[SavedPaperOut])
def list_saved_papers(
    project_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> list[SavedPaper]:
    """The papers saved in one of the caller's projects, newest first."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    project = _own_project(db, user.id, project_id)

    return list(
        db.execute(
            select(SavedPaper)
            .where(SavedPaper.project_id == project.id)
            .order_by(SavedPaper.created_at.desc(), SavedPaper.id.desc())
        )
        .scalars()
        .all()
    )


@router.post(
    "/{project_id}/papers",
    response_model=SavedPaperOut,
    status_code=status.HTTP_201_CREATED,
)
def save_paper(
    project_id: uuid.UUID,
    payload: PaperIn,
    response: Response,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> SavedPaper:
    """Save a paper into a project, or return the one already there.

    Saving the same paper again is not an error and never overwrites what
    was stored the first time.
    """
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    project = _own_project(db, user.id, project_id, lock=True)

    record = payload.stored()

    existing = list(
        db.execute(
            select(SavedPaper).where(SavedPaper.project_id == project.id)
        )
        .scalars()
        .all()
    )

    for row in existing:
        if same_paper(record, _as_record(row)):
            response.status_code = status.HTTP_200_OK
            return row

    if len(existing) >= MAX_PAPERS_PER_PROJECT:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=TOO_MANY
        )

    key = dedup_key(record)
    paper = SavedPaper(
        project_id=project.id,
        dedup_key=key,
        status="metadata_only",
        **record,
    )
    db.add(paper)
    try:
        db.commit()
    except IntegrityError:
        # Another request saved the same paper first; that one stands.
        db.rollback()
        already = db.execute(
            select(SavedPaper).where(
                SavedPaper.project_id == project.id,
                SavedPaper.dedup_key == key,
            )
        ).scalar_one_or_none()
        if already is None:
            raise
        response.status_code = status.HTTP_200_OK
        return already

    db.refresh(paper)
    return paper


@router.delete(
    "/{project_id}/papers/{paper_id}", status_code=status.HTTP_204_NO_CONTENT
)
def remove_saved_paper(
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    clerk_user_id: str = Depends(get_current_clerk_user_id),
    db: Session = Depends(get_db),
) -> Response:
    """Remove one saved paper from one of the caller's projects."""
    user = get_me(clerk_user_id=clerk_user_id, db=db)
    project = _own_project(db, user.id, project_id)

    result = db.execute(
        delete(SavedPaper).where(
            SavedPaper.id == paper_id,
            SavedPaper.project_id == project.id,
        )
    )
    db.commit()

    if result.rowcount == 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=PAPER_NOT_FOUND
        )

    return Response(status_code=status.HTTP_204_NO_CONTENT)
