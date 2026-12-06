"""Turning parsed sections into passages a summary can point at.

A passage id is stable for the same text in the same paper and carries
part of its own text hash, so an id from another paper never resolves
here. Re-parsing marks the old rows superseded and keeps them, so a
summary written earlier still opens its sources.
"""
import hashlib
import uuid
from dataclasses import dataclass

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.papers.grobid import PARSER_VERSION, Section
from app.db.models import Passage


@dataclass(frozen=True)
class BuiltPassage:
    passage_id: str
    ordinal: int
    section: str | None
    text: str
    page: int | None
    coords: list[dict]
    text_hash: str


def file_hash(data: bytes) -> str:
    """The paper hash: a digest of the file exactly as uploaded."""
    return hashlib.sha256(data).hexdigest()


def text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def build(sections: list[Section]) -> list[BuiltPassage]:
    """One passage per sentence, numbered across the whole paper."""
    built: list[BuiltPassage] = []
    for section in sections:
        for sentence in section.sentences:
            text = " ".join(sentence.text.split())
            if not text:
                continue
            digest = text_hash(text)
            ordinal = len(built)
            built.append(
                BuiltPassage(
                    # The hash fragment keeps ids from one paper from
                    # looking like ids from another.
                    passage_id=f"p{ordinal:04d}-{digest[:8]}",
                    ordinal=ordinal,
                    section=section.name,
                    text=text,
                    page=sentence.page,
                    coords=list(sentence.coords),
                    text_hash=digest,
                )
            )
    return built


def save(
    db: Session,
    paper_id: uuid.UUID,
    paper_hash: str,
    built: list[BuiltPassage],
) -> int:
    """Store a new parse, keeping whatever was there before.

    Older rows are marked superseded rather than removed, and a row that
    is written again for the same parse is left as it is.
    """
    db.execute(
        update(Passage)
        .where(
            Passage.paper_id == paper_id,
            Passage.superseded.is_(False),
        )
        .values(superseded=True)
    )

    existing = set(
        db.execute(
            select(Passage.passage_id).where(Passage.paper_id == paper_id)
        )
        .scalars()
        .all()
    )

    added = 0
    for entry in built:
        if entry.passage_id in existing:
            # Same text in the same paper: bring the old row back into use.
            db.execute(
                update(Passage)
                .where(
                    Passage.paper_id == paper_id,
                    Passage.passage_id == entry.passage_id,
                )
                .values(
                    superseded=False,
                    ordinal=entry.ordinal,
                    section=entry.section,
                    page=entry.page,
                    coords=entry.coords,
                    paper_hash=paper_hash,
                    parser_version=PARSER_VERSION,
                )
            )
            continue

        db.add(
            Passage(
                paper_id=paper_id,
                passage_id=entry.passage_id,
                ordinal=entry.ordinal,
                section=entry.section,
                text=entry.text,
                page=entry.page,
                coords=entry.coords,
                text_hash=entry.text_hash,
                paper_hash=paper_hash,
                parser_version=PARSER_VERSION,
            )
        )
        added += 1

    db.commit()
    return added


def current(db: Session, paper_id: uuid.UUID) -> list[Passage]:
    """The passages from the newest parse, in reading order."""
    return list(
        db.execute(
            select(Passage)
            .where(
                Passage.paper_id == paper_id,
                Passage.superseded.is_(False),
            )
            .order_by(Passage.ordinal)
        )
        .scalars()
        .all()
    )


def known_ids(db: Session, paper_id: uuid.UUID) -> set[str]:
    """Every passage id this paper has ever had.

    Anchors are checked against this, so a link in an older summary keeps
    working while an id from a different paper is still refused.
    """
    return set(
        db.execute(
            select(Passage.passage_id).where(Passage.paper_id == paper_id)
        )
        .scalars()
        .all()
    )


def find(db: Session, paper_id: uuid.UUID, passage_id: str) -> Passage | None:
    return db.execute(
        select(Passage).where(
            Passage.paper_id == paper_id,
            Passage.passage_id == passage_id,
        )
    ).scalar_one_or_none()
