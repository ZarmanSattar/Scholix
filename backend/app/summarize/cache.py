"""Where a summary is looked for before one is written again.

Three places, in order: Redis, then the summaries table, then nowhere, and
only then is the model asked. A new summary goes into PostgreSQL first and
into Redis afterwards, so losing the cache loses nothing.

Redis is never allowed to fail a request. Every call here swallows its own
trouble and reports a miss instead.
"""
import json
import uuid

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.db.models import Summary
from app.papers import summary_keys

# A summary of a fixed file by a fixed model does not change, so it is kept
# for a long time. The key carries everything that could change it.
TTL_SECONDS = 30 * 24 * 60 * 60

# What a cached entry is allowed to contain, so a stale entry can never
# introduce a field of its own.
PAYLOAD_KEYS = (
    "paper_id",
    "mode",
    "level",
    "summary_text",
    "problem",
    "methodology",
    "results",
    "limitations",
    "incomplete_fields",
    "source_anchors",
    "provider",
    "model",
    "prompt_version",
    "parser_version",
)


def key(
    user_id: uuid.UUID | str,
    project_id: uuid.UUID | str,
    paper_hash: str,
    level: str,
    provider_model: str,
    prompt_version: str,
    parser_version: str,
) -> str:
    """Everything that makes one summary a different summary.

    The provider and the model travel together, so a local answer and a
    backup answer never land on the same key.
    """
    return ":".join(
        (
            summary_keys.KEY_PREFIX,
            str(user_id),
            str(project_id),
            str(paper_hash),
            str(level),
            str(provider_model),
            str(prompt_version),
            str(parser_version),
        )
    )


def _tidy(payload: object) -> dict | None:
    """A cached entry, reduced to the keys a summary may have."""
    if not isinstance(payload, dict):
        return None
    out = {name: payload.get(name) for name in PAYLOAD_KEYS}
    if not isinstance(out.get("summary_text"), str) or not out["summary_text"]:
        return None
    if not isinstance(out.get("incomplete_fields"), list):
        out["incomplete_fields"] = []
    if not isinstance(out.get("source_anchors"), list):
        out["source_anchors"] = []
    return out


def read(cache_key: str) -> dict | None:
    """What Redis has, or nothing at all. Never raises."""
    try:
        connection = summary_keys.client()
        try:
            raw = connection.get(cache_key)
        finally:
            connection.close()
    except Exception:
        # A cache that is down is simply a miss.
        return None
    if not raw:
        return None
    try:
        loaded = json.loads(raw)
    except (ValueError, TypeError):
        return None
    return _tidy(loaded)


def write(cache_key: str, payload: dict) -> bool:
    """Put one summary in Redis. Never raises; says whether it landed."""
    try:
        connection = summary_keys.client()
        try:
            connection.set(cache_key, json.dumps(payload), ex=TTL_SECONDS)
        finally:
            connection.close()
    except Exception:
        return False
    return True


def payload_of(row: Summary) -> dict:
    """A stored row in the shape the cache and the API both use."""
    return {
        "paper_id": str(row.paper_id),
        "mode": row.mode,
        "level": row.level,
        "summary_text": row.summary_text,
        "problem": row.problem,
        "methodology": row.methodology,
        "results": row.results,
        "limitations": row.limitations,
        "incomplete_fields": list(row.incomplete_fields or []),
        "source_anchors": list(row.source_anchors or []),
        "provider": row.provider,
        "model": row.model,
        "prompt_version": row.prompt_version,
        "parser_version": row.parser_version,
    }


def stored(
    db: Session,
    paper_id: uuid.UUID,
    level: str,
    paper_hash: str,
    provider_model: str,
    prompt_version: str,
    parser_version: str,
) -> Summary | None:
    """The stored summary with exactly this identity, if there is one."""
    return db.execute(
        select(Summary).where(
            Summary.paper_id == paper_id,
            Summary.level == level,
            Summary.paper_hash == paper_hash,
            Summary.provider_model == provider_model,
            Summary.prompt_version == prompt_version,
            Summary.parser_version == parser_version,
        )
    ).scalar_one_or_none()


def latest(db: Session, paper_id: uuid.UUID) -> dict:
    """The newest stored summary for each level."""
    out: dict = {}
    rows = (
        db.execute(
            select(Summary)
            .where(Summary.paper_id == paper_id)
            .order_by(Summary.created_at.desc(), Summary.id.desc())
        )
        .scalars()
        .all()
    )
    for row in rows:
        out.setdefault(row.level, row)
    return out


def lookup(
    db: Session,
    user_id: uuid.UUID,
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    level: str,
    paper_hash: str,
    provider_model: str,
    prompt_version: str,
    parser_version: str,
) -> tuple[dict | None, str | None]:
    """Redis, then PostgreSQL, then nothing.

    Returns the summary and where it came from, so a caller can say
    whether a model had to be asked at all.
    """
    cache_key = key(
        user_id,
        project_id,
        paper_hash,
        level,
        provider_model,
        prompt_version,
        parser_version,
    )

    cached = read(cache_key)
    if cached is not None:
        return cached, "cache"

    row = stored(
        db,
        paper_id,
        level,
        paper_hash,
        provider_model,
        prompt_version,
        parser_version,
    )
    if row is not None:
        payload = payload_of(row)
        # Warm the cache again, so the next read is cheap. A cache that is
        # still down changes nothing.
        write(cache_key, payload)
        return payload, "stored"

    return None, None


def remember(
    db: Session,
    user_id: uuid.UUID,
    project_id: uuid.UUID,
    paper_id: uuid.UUID,
    paper_hash: str,
    payload: dict,
    provider_model: str,
) -> Summary:
    """Keep a new summary: PostgreSQL first, then Redis.

    Writing the durable copy first is what makes a cache loss harmless.
    """
    values = {
        "paper_id": paper_id,
        "level": payload["level"],
        "mode": payload["mode"],
        "summary_text": payload["summary_text"],
        "problem": payload["problem"],
        "methodology": payload["methodology"],
        "results": payload["results"],
        "limitations": payload["limitations"],
        "incomplete_fields": list(payload["incomplete_fields"]),
        "source_anchors": list(payload["source_anchors"]),
        "provider": payload["provider"],
        "model": payload["model"],
        "provider_model": provider_model,
        "prompt_version": payload["prompt_version"],
        "parser_version": payload["parser_version"],
        "paper_hash": paper_hash,
    }

    statement = (
        insert(Summary)
        .values(**values)
        .on_conflict_do_update(
            constraint="uq_summaries_identity",
            set_={
                name: values[name]
                for name in (
                    "mode",
                    "summary_text",
                    "problem",
                    "methodology",
                    "results",
                    "limitations",
                    "incomplete_fields",
                    "source_anchors",
                    "provider",
                    "model",
                )
            },
        )
        .returning(Summary.id)
    )
    row_id = db.execute(statement).scalar_one()
    db.commit()

    write(
        key(
            user_id,
            project_id,
            paper_hash,
            payload["level"],
            provider_model,
            payload["prompt_version"],
            payload["parser_version"],
        ),
        payload,
    )

    return db.get(Summary, row_id)
