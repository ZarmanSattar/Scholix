"""Talking to Ollama on this computer.

Only the three calls Scholix needs: generate with a fixed JSON shape,
embed, and asking which models are already loaded.
"""
from app.ai.net import (
    ServiceUnavailable,
    as_json,
    request,
    require_local_model,
    require_loopback,
)
from app.core.config import settings

GENERATE_KEEP_ALIVE = "30m"
EMBED_KEEP_ALIVE = "10m"


def _base() -> str:
    url = settings.ollama_url.rstrip("/")
    require_loopback(url)
    return url


def loaded_models(timeout: float = 3.0) -> set[str]:
    """The models Ollama currently has in memory."""
    reply = request(f"{_base()}/api/ps", timeout=timeout)
    if reply.status != 200:
        raise ServiceUnavailable("the local model service refused the request")
    payload = as_json(reply)
    running = payload.get("models")
    names: set[str] = set()
    if isinstance(running, list):
        for entry in running:
            if isinstance(entry, dict):
                name = entry.get("name") or entry.get("model")
                if isinstance(name, str) and name:
                    names.add(name)
    return names


def is_loaded(model: str, timeout: float = 3.0) -> bool:
    """Whether this model is already in memory, so a call will be quick."""
    require_local_model(model)
    wanted = model.strip()
    names = loaded_models(timeout=timeout)
    if wanted in names:
        return True
    # Ollama reports "name:latest" for a bare name.
    if ":" not in wanted and f"{wanted}:latest" in names:
        return True
    return False


def generate(
    model: str,
    prompt: str,
    schema: dict | None,
    timeout: float,
    num_predict: int = 128,
    num_ctx: int | None = None,
) -> dict:
    """One generation, not streamed, with a fixed answer shape."""
    require_local_model(model)
    body: dict = {
        "model": model,
        "prompt": prompt,
        "stream": False,
        "keep_alive": GENERATE_KEEP_ALIVE,
        "options": {
            "temperature": 0,
            "num_predict": num_predict,
            "num_ctx": num_ctx if num_ctx is not None else settings.qwen_num_ctx,
        },
    }
    if schema is not None:
        body["format"] = schema

    reply = request(
        f"{_base()}/api/generate", method="POST", payload=body, timeout=timeout
    )
    if reply.status != 200:
        raise ServiceUnavailable("the local model service refused the request")
    return as_json(reply)


def warm(model: str, timeout: float = 120.0) -> None:
    """Load a model into memory, generating nothing."""
    require_local_model(model)
    reply = request(
        f"{_base()}/api/generate",
        method="POST",
        payload={
            "model": model,
            "prompt": "",
            "stream": False,
            "keep_alive": GENERATE_KEEP_ALIVE,
            "options": {"num_predict": 0},
        },
        timeout=timeout,
    )
    if reply.status != 200:
        raise ServiceUnavailable("the local model service refused the request")


def embed(model: str, inputs: list[str], timeout: float = 120.0) -> list[list[float]]:
    """Embed one or more pieces of text."""
    require_local_model(model)
    if not inputs:
        return []

    reply = request(
        f"{_base()}/api/embed",
        method="POST",
        payload={
            "model": model,
            "input": inputs,
            "keep_alive": EMBED_KEEP_ALIVE,
        },
        timeout=timeout,
    )
    if reply.status != 200:
        raise ServiceUnavailable("the local model service refused the request")

    payload = as_json(reply)
    vectors = payload.get("embeddings")
    if not isinstance(vectors, list) or len(vectors) != len(inputs):
        raise ServiceUnavailable("the local model service sent an unexpected reply")

    cleaned: list[list[float]] = []
    for vector in vectors:
        if not isinstance(vector, list) or not vector:
            raise ServiceUnavailable("the local model service sent an empty vector")
        cleaned.append([float(value) for value in vector])
    return cleaned
