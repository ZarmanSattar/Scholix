"""Which model writes the summary, and the one way it is asked.

"local" is the default and keeps everything on this computer: the loopback
and local model guards in app/ai live unchanged underneath. "groq" is a
manual, clearly labelled backup, chosen only by SUMMARY_PROVIDER in the
environment and never reached for automatically when the local model is
unhappy.

Every call says what kind of call it is, and the kind decides how many
tokens the answer may use. A TLDR does not need the room a whole
structured summary does, and asking for less is most of why a summary now
takes a fraction of the time it did.

The input allowance is also asked for by kind, because the backup's
per-minute allowance is the real limit there: there is no point building a
prompt the key could never send in one minute.

Only one local generation runs at a time. The lock is the one the query
decomposer already uses, so a summary and a search never ask the local
model to work at once.
"""
from app.ai import decompose, groq, ollama
from app.ai.net import LocalOnlyError, ServiceTimeout, ServiceUnavailable
from app.core.config import settings
from app.summarize import chunker, prompts

LOCAL = "local"
GROQ = "groq"

LABELS = {LOCAL: "local", GROQ: "groq (backup)"}

NOT_CONFIGURED = groq.NOT_CONFIGURED
RATE_LIMITED = groq.RATE_LIMITED
UNAVAILABLE = "provider_unavailable"
SLOW = "provider_slow"
REFUSED = "provider_refused"
BUSY = "provider_busy"

MESSAGES = {
    UNAVAILABLE: (
        "The summarizer model could not be reached. Try again once it is "
        "running."
    ),
    SLOW: (
        "The summarizer model did not answer in time. It may be busy, or "
        "this paper may be long for it. Try again, or pick a shorter summary."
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

# ---------------------------------------------------------- the call kinds

CALL_TLDR = "tldr"
CALL_OVERVIEW = "overview"
CALL_FIELD = "field"
CALL_FINAL = "final"
CALL_ABSTRACT = "abstract"
# Only used on the fallback path, for a paper with no sections at all.
CALL_MAP = "map"
CALL_REDUCE = "reduce"
CALL_COMBINE = "combine"

DEFAULT_CALL = CALL_OVERVIEW

# How many tokens each kind of answer may use. These replace the single
# allowance every call used to share.
MAX_TOKENS = {
    CALL_TLDR: 250,
    CALL_OVERVIEW: 500,
    CALL_FIELD: 350,
    CALL_FINAL: 250,
    CALL_ABSTRACT: 250,
    CALL_MAP: 400,
    CALL_REDUCE: 400,
    CALL_COMBINE: 700,
}

# Room left for the model's own framing when the backup's whole allowance
# has to cover one call, and the least input worth sending at all.
GROQ_INPUT_MARGIN = 200
GROQ_MIN_INPUT = 600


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


def max_tokens(kind: str = DEFAULT_CALL) -> int:
    """How long this kind of answer may be."""
    return MAX_TOKENS.get(kind, MAX_TOKENS[DEFAULT_CALL])


def input_cap(kind: str = DEFAULT_CALL) -> int:
    """How much paper text one call of this kind may carry.

    The local model is bounded by its context. The backup is bounded by
    what its key may send in a minute, which on a free key is the far
    smaller number, so a prompt is cut to fit that instead.
    """
    cap = int(chunker.INPUT_TOKEN_CAP)
    if name() == GROQ:
        allowance = groq.tokens_per_minute()
        if allowance > 0:
            room = allowance - max_tokens(kind) - GROQ_INPUT_MARGIN
            cap = max(GROQ_MIN_INPUT, min(cap, room))
    return cap


def call_timeout(remaining: float) -> float:
    """How long one call may take, given what the job has left."""
    if remaining is None:
        return CALL_CEILING_SECONDS
    return max(min(float(remaining), CALL_CEILING_SECONDS), CALL_FLOOR_SECONDS)


def _local(prompt: str, timeout: float, kind: str) -> str:
    lock = decompose._generating
    if not lock.acquire(timeout=min(LOCK_WAIT_SECONDS, max(timeout, 1.0))):
        raise ProviderError(BUSY, retryable=True)
    try:
        payload = ollama.generate(
            model=model(),
            prompt=prompt,
            schema=prompts.ANSWER_SCHEMA,
            timeout=timeout,
            num_predict=max_tokens(kind),
            num_ctx=chunker.CONTEXT_TOKENS,
        )
    except LocalOnlyError:
        # The loopback and local model guards refused before anything left.
        raise ProviderError(REFUSED, retryable=False) from None
    except ServiceTimeout:
        # Before ServiceUnavailable, which it is a kind of: it was reached,
        # but did not answer in time.
        raise ProviderError(SLOW, retryable=True) from None
    except ServiceUnavailable:
        raise ProviderError(UNAVAILABLE, retryable=True) from None
    finally:
        lock.release()

    return str(payload.get("response") or "")


def _groq(prompt: str, timeout: float, kind: str, guard) -> str:
    try:
        return groq.generate(
            prompt,
            timeout=timeout,
            max_tokens=max_tokens(kind),
            guard=guard,
        )
    except groq.GroqError as error:
        raise ProviderError(
            error.code, retryable=error.retryable, message=error.message
        ) from None


def generate(
    prompt: str,
    timeout: float,
    kind: str = DEFAULT_CALL,
    guard=None,
) -> str:
    """One answer, from whichever provider is configured.

    `guard` is only used by the backup, whose pacing may have to wait: it
    raises if the job has been cancelled or has run out of time, and
    returns the seconds the job has left.
    """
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
        return _groq(prompt, timeout, kind, guard)
    return _local(prompt, timeout, kind)
