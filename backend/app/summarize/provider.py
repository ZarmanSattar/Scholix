"""Which model writes the summary, and the one way it is asked.

"local" is the default and keeps everything on this computer: the loopback
and local model guards in app/ai live unchanged underneath. "groq" is a
manual, clearly labelled backup, chosen only by SUMMARY_PROVIDER in the
environment and never reached for automatically when the local model is
unhappy.

Only one generation runs at a time. The lock is the one the query
decomposer already uses, so a summary and a search never ask the local
model to work at once.
"""
from app.ai import decompose, groq, ollama
from app.ai.net import LocalOnlyError, ServiceUnavailable
from app.core.config import settings
from app.summarize import chunker, prompts

LOCAL = "local"
GROQ = "groq"

LABELS = {LOCAL: "local", GROQ: "groq (backup)"}

NOT_CONFIGURED = groq.NOT_CONFIGURED
RATE_LIMITED = groq.RATE_LIMITED
UNAVAILABLE = "provider_unavailable"
REFUSED = "provider_refused"
BUSY = "provider_busy"

MESSAGES = {
    UNAVAILABLE: (
        "The summarizer model could not be reached. Try again once it is "
        "running."
    ),
    REFUSED: "The summarizer model refused the request.",
    BUSY: (
        "The model is busy with another request. Try this again in a "
        "moment."
    ),
}

# How long one call may take, whatever the job has left.
CALL_CEILING_SECONDS = 300.0
CALL_FLOOR_SECONDS = 5.0

# How long to wait for the shared lock before giving up.
LOCK_WAIT_SECONDS = 60.0

NUM_PREDICT = 1200


class ProviderError(RuntimeError):
    """A clean failure, with a code and a sentence safe to show."""

    def __init__(self, code: str, retryable: bool, message: str | None = None):
        self.code = code
        self.retryable = retryable
        self.message = message or MESSAGES.get(
            code, groq.MESSAGES.get(code, MESSAGES[UNAVAILABLE])
        )
        super().__init__(self.message)


def name() -> str:
    """The provider in use. Anything unrecognised means the local one."""
    chosen = str(settings.summary_provider or LOCAL).strip().casefold()
    return GROQ if chosen == GROQ else LOCAL


def label() -> str:
    """How the provider is named to a reader."""
    return LABELS[name()]


def model() -> str:
    """The model the chosen provider would use."""
    if name() == GROQ:
        return groq.model_name()
    return str(settings.qwen_model or "")


def provider_model() -> str:
    """Provider and model together, as used in a summary's identity.

    Keeping both in one value is what stops a local answer and a backup
    answer from ever sharing a cache key or a stored row.
    """
    return f"{name()}:{model()}"


def configured() -> bool:
    """Whether the chosen provider has what it needs to run."""
    if name() == GROQ:
        return groq.configured()
    return bool(model().strip())


def call_timeout(remaining: float) -> float:
    """How long one call may take, given what the job has left."""
    if remaining is None:
        return CALL_CEILING_SECONDS
    return max(min(float(remaining), CALL_CEILING_SECONDS), CALL_FLOOR_SECONDS)


def _local(prompt: str, timeout: float) -> str:
    lock = decompose._generating
    if not lock.acquire(timeout=min(LOCK_WAIT_SECONDS, max(timeout, 1.0))):
        raise ProviderError(BUSY, retryable=True)
    try:
        payload = ollama.generate(
            model=model(),
            prompt=prompt,
            schema=prompts.ANSWER_SCHEMA,
            timeout=timeout,
            num_predict=NUM_PREDICT,
            num_ctx=chunker.CONTEXT_TOKENS,
        )
    except LocalOnlyError:
        # The loopback and local model guards refused before anything left.
        raise ProviderError(REFUSED, retryable=False) from None
    except ServiceUnavailable:
        raise ProviderError(UNAVAILABLE, retryable=True) from None
    finally:
        lock.release()

    return str(payload.get("response") or "")


def _groq(prompt: str, timeout: float) -> str:
    try:
        return groq.generate(prompt, timeout=timeout, max_tokens=NUM_PREDICT)
    except groq.GroqError as error:
        raise ProviderError(
            error.code, retryable=error.retryable, message=error.message
        ) from None


def generate(prompt: str, timeout: float) -> str:
    """One answer, from whichever provider is configured."""
    if not configured():
        raise ProviderError(
            NOT_CONFIGURED,
            retryable=False,
            message=(
                groq.MESSAGES[NOT_CONFIGURED]
                if name() == GROQ
                else "No summarizer model is set, so nothing can be written."
            ),
        )
    if name() == GROQ:
        return _groq(prompt, timeout)
    return _local(prompt, timeout)
