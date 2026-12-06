"""Indexing papers and putting them in similarity order (FR-1.4, FR-1.5).

Indexing happens a few papers at a time, so one request never blocks for
long. Nothing here saves a paper to a project: the vector store holds a
hash of the text and nothing else.
"""
import time

from app.ai import ollama, vectors
from app.ai.net import LocalOnlyError, ServiceUnavailable
from app.core.config import settings

# How many new papers one request will embed.
BATCH = 6

UNAVAILABLE_MESSAGE = (
    "Relevance ordering needs the local model and vector store, which are "
    "not answering. Your results are unchanged."
)


def embed_text(paper: dict) -> tuple[str, bool]:
    """The text to embed, and whether the abstract was missing.

    With an abstract it is the title and the abstract. Without one it is
    the title plus whatever other metadata the sources gave, so a paper
    with no abstract can still be placed, and it is marked as such.
    """
    title = " ".join((paper.get("title") or "").split())
    abstract = " ".join((paper.get("abstract") or "").split())

    if abstract:
        text = f"{title}. {abstract}"
        missing = False
    else:
        extra = [
            " ".join(str(paper.get(field) or "").split())
            for field in ("venue", "year")
        ]
        text = ". ".join([title, *[piece for piece in extra if piece]])
        missing = True

    return text[: settings.embed_text_chars].strip(), missing


def _plan(user_id: str, papers: list[dict]) -> list[dict]:
    """One entry per paper: its text, whether it lacked an abstract, its id."""
    model = settings.embed_model
    plan = []
    for position, paper in enumerate(papers):
        text, missing = embed_text(paper)
        digest = vectors.text_hash(text)
        plan.append({
            "paper_id": paper.get("id"),
            "position": position,
            "text": text,
            "missing_abstract": missing,
            "point_id": vectors.point_id(user_id, model, digest),
            "text_hash": digest,
        })
    return plan


def rank(user_id: str, query: str, papers: list[dict]) -> dict:
    """Index a few papers, or answer with the relevance order.

    Returns one of:
      {"state": "working", "done": n, "total": m}
      {"state": "ready", "order": [...]}
      {"state": "unavailable", "message": "..."}
    """
    model = settings.embed_model

    try:
        plan = _plan(user_id, papers)
        # Papers with the same metadata share one point, so identical
        # entries are embedded once.
        unique: dict[str, dict] = {}
        for entry in plan:
            unique.setdefault(entry["point_id"], entry)

        point_ids = list(unique)
        stored = vectors.stored_ids(user_id, point_ids)
        outstanding = [
            entry for point_id, entry in unique.items() if point_id not in stored
        ]

        if outstanding:
            batch = outstanding[:BATCH]
            vectors_made = ollama.embed(model, [entry["text"] for entry in batch])
            vectors.upsert([
                {
                    "id": entry["point_id"],
                    "vector": vector,
                    # Owner, model and a hash of the text. Never the text.
                    "payload": {
                        "user_id": user_id,
                        "model": model,
                        "text_hash": entry["text_hash"],
                    },
                }
                for entry, vector in zip(batch, vectors_made)
            ])
            return {
                "state": "working",
                "done": len(stored) + len(batch),
                "total": len(point_ids),
            }

        query_vector = ollama.embed(model, [query])[0]
        scores = vectors.search(
            query_vector, user_id, point_ids, limit=len(point_ids)
        )
    except (ServiceUnavailable, LocalOnlyError):
        return {"state": "unavailable", "message": UNAVAILABLE_MESSAGE}

    # Most similar first; papers the store did not score keep their place
    # at the end, and equal scores keep the order they arrived in.
    def sort_key(entry: dict) -> tuple[int, float, int]:
        score = scores.get(entry["point_id"])
        if score is None:
            return (1, 0.0, entry["position"])
        return (0, -score, entry["position"])

    ordered = sorted(plan, key=sort_key)

    return {
        "state": "ready",
        "order": [
            {
                "id": entry["paper_id"],
                "score": scores.get(entry["point_id"]),
                "missing_abstract": entry["missing_abstract"],
            }
            for entry in ordered
        ],
    }


def embed_timing(texts: list[str]) -> float:
    """Embed some texts and report how long it took, for the live check."""
    started = time.monotonic()
    ollama.embed(settings.embed_model, texts)
    return time.monotonic() - started
