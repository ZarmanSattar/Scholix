"""The vector store for discovery ranking (FR-1.5).

Qdrant runs on this computer and is reached over its REST interface with
the standard library only. A point carries the user it belongs to, the
model that made it and a hash of the text that was embedded. Query text
and query vectors are never stored.
"""
import hashlib
import uuid

from app.ai.net import ServiceUnavailable, as_json, request, require_loopback
from app.core.config import settings

COLLECTION = "discovery_embeddings"
VECTOR_SIZE = 1024
DISTANCE = "Cosine"

# A fixed namespace, so the same text for the same user and model always
# lands on the same point.
POINT_NAMESPACE = uuid.UUID("6f3f6a9e-6d2a-4b1e-9f7c-2f5a7c9d1b40")

_ensured = False


def reset_state() -> None:
    """Forget that the collection was checked, for tests."""
    global _ensured
    _ensured = False


def _base() -> str:
    url = settings.qdrant_url.rstrip("/")
    require_loopback(url)
    return url


def text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def point_id(user_id: str, model: str, digest: str) -> str:
    """A stable id from the user, the model and the text, and nothing else."""
    return str(uuid.uuid5(POINT_NAMESPACE, f"{user_id}|{model}|{digest}"))


def ensure_collection() -> None:
    """Create the collection and its user index if they are not there."""
    global _ensured
    if _ensured:
        return

    base = _base()
    existing = request(f"{base}/collections/{COLLECTION}", timeout=10.0)

    if existing.status == 404:
        created = request(
            f"{base}/collections/{COLLECTION}",
            method="PUT",
            payload={
                "vectors": {"size": VECTOR_SIZE, "distance": DISTANCE}
            },
            timeout=30.0,
        )
        # A racing creation is fine; the collection is what matters.
        if created.status not in (200, 409):
            raise ServiceUnavailable("the vector store refused the request")
    elif existing.status != 200:
        raise ServiceUnavailable("the vector store refused the request")

    indexed = request(
        f"{base}/collections/{COLLECTION}/index?wait=true",
        method="PUT",
        payload={"field_name": "user_id", "field_schema": "keyword"},
        timeout=30.0,
    )
    if indexed.status not in (200, 409):
        raise ServiceUnavailable("the vector store refused the request")

    _ensured = True


def upsert(points: list[dict]) -> None:
    """Store vectors. Each point carries only its owner, model and hash."""
    if not points:
        return
    ensure_collection()
    reply = request(
        f"{_base()}/collections/{COLLECTION}/points?wait=true",
        method="PUT",
        payload={"points": points},
        timeout=60.0,
    )
    if reply.status != 200:
        raise ServiceUnavailable("the vector store refused the request")


def search(
    vector: list[float], user_id: str, ids: list[str], limit: int
) -> dict[str, float]:
    """Similarity for one user's own points, limited to the ids given."""
    if not ids:
        return {}
    ensure_collection()

    reply = request(
        f"{_base()}/collections/{COLLECTION}/points/query",
        method="POST",
        payload={
            "query": vector,
            "filter": {
                "must": [
                    {"key": "user_id", "match": {"value": user_id}},
                    {"has_id": ids},
                ]
            },
            "limit": limit,
            "with_payload": False,
        },
        timeout=30.0,
    )
    if reply.status != 200:
        raise ServiceUnavailable("the vector store refused the request")

    payload = as_json(reply)
    result = payload.get("result")
    # Qdrant answers {"result": {"points": [...]}}; older builds answer
    # {"result": [...]}.
    rows = result.get("points") if isinstance(result, dict) else result
    if not isinstance(rows, list):
        raise ServiceUnavailable("the vector store sent an unexpected reply")

    scores: dict[str, float] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        identifier = row.get("id")
        score = row.get("score")
        if isinstance(identifier, (str, int)) and isinstance(
            score, (int, float)
        ):
            scores[str(identifier)] = float(score)
    return scores


def stored_ids(user_id: str, ids: list[str]) -> set[str]:
    """Which of these points this user already has."""
    if not ids:
        return set()
    ensure_collection()

    reply = request(
        f"{_base()}/collections/{COLLECTION}/points/scroll",
        method="POST",
        payload={
            "filter": {
                "must": [
                    {"key": "user_id", "match": {"value": user_id}},
                    {"has_id": ids},
                ]
            },
            "limit": len(ids),
            "with_payload": False,
            "with_vector": False,
        },
        timeout=30.0,
    )
    if reply.status != 200:
        raise ServiceUnavailable("the vector store refused the request")

    payload = as_json(reply)
    result = payload.get("result")
    rows = result.get("points") if isinstance(result, dict) else result
    if not isinstance(rows, list):
        raise ServiceUnavailable("the vector store sent an unexpected reply")

    found: set[str] = set()
    for row in rows:
        if isinstance(row, dict) and isinstance(row.get("id"), (str, int)):
            found.add(str(row["id"]))
    return found


def delete_user(user_id: str) -> None:
    """Remove every vector belonging to one user.

    A collection that is not there means there is nothing to remove, which
    counts as done. Anything else is a failure the caller can retry.
    """
    base = _base()
    existing = request(f"{base}/collections/{COLLECTION}", timeout=10.0)
    if existing.status == 404:
        return
    if existing.status != 200:
        raise ServiceUnavailable("the vector store refused the request")

    reply = request(
        f"{base}/collections/{COLLECTION}/points/delete?wait=true",
        method="POST",
        payload={
            "filter": {
                "must": [{"key": "user_id", "match": {"value": user_id}}]
            }
        },
        timeout=60.0,
    )
    if reply.status != 200:
        raise ServiceUnavailable("the vector store refused the request")
