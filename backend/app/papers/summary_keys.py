"""The Redis keys a user's summaries live under.

Only what Prompt 2 needs: whether the cache answers, and removing one
user's keys when their account goes. The summary cache itself is built
later and can use the key shape and the client from here.

Nothing here logs or returns the address or any credential.
"""
import uuid

import redis

from app.core.config import settings

# summary:{user_id}:{project}:{paper_hash}:{level}:{provider_model}:...
KEY_PREFIX = "summary"

# Short, so a cache that is down never holds a request up for long.
CONNECT_TIMEOUT = 0.5
OPERATION_TIMEOUT = 1.0

SCAN_BATCH = 500


def user_pattern(user_id: uuid.UUID | str) -> str:
    """Every key belonging to one user."""
    return f"{KEY_PREFIX}:{user_id}:*"


def project_pattern(
    user_id: uuid.UUID | str, project_id: uuid.UUID | str
) -> str:
    """Every key belonging to one project of one user."""
    return f"{KEY_PREFIX}:{user_id}:{project_id}:*"


def client() -> "redis.Redis":
    return redis.Redis.from_url(
        settings.redis_url,
        socket_connect_timeout=CONNECT_TIMEOUT,
        socket_timeout=OPERATION_TIMEOUT,
        decode_responses=True,
    )


def reachable() -> bool:
    """Whether the cache answers. Never raises."""
    try:
        connection = client()
        try:
            return bool(connection.ping())
        finally:
            connection.close()
    except Exception:
        # Any failure simply means the cache is not available.
        return False


def delete_project_keys(
    user_id: uuid.UUID | str, project_id: uuid.UUID | str
) -> int:
    """Remove one project's summary keys.

    Raises if the cache cannot be reached; the caller decides whether that
    matters.
    """
    connection = client()
    try:
        removed = 0
        batch: list[str] = []
        for key in connection.scan_iter(
            match=project_pattern(user_id, project_id), count=SCAN_BATCH
        ):
            batch.append(key)
            if len(batch) >= SCAN_BATCH:
                removed += int(connection.delete(*batch) or 0)
                batch = []
        if batch:
            removed += int(connection.delete(*batch) or 0)
        return removed
    finally:
        connection.close()


def delete_user_keys(user_id: uuid.UUID | str) -> int:
    """Remove one user's summary keys.

    Raises if the cache cannot be reached, so the deletion step fails and
    can be retried rather than leaving a user's summaries cached.
    """
    connection = client()
    try:
        removed = 0
        batch: list[str] = []
        for key in connection.scan_iter(
            match=user_pattern(user_id), count=SCAN_BATCH
        ):
            batch.append(key)
            if len(batch) >= SCAN_BATCH:
                removed += int(connection.delete(*batch) or 0)
                batch = []
        if batch:
            removed += int(connection.delete(*batch) or 0)
        return removed
    finally:
        connection.close()
