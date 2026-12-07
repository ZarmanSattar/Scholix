"""The Groq backup provider: a manual, clearly labelled alternative.

This is never chosen automatically. It runs only when SUMMARY_PROVIDER is
set to "groq" in the environment, and it refuses to run at all unless both
a key and a model have been named.

A free key allows only a few thousand tokens a minute, so every call is
paced: what has been sent in the last sixty seconds is remembered, and a
call that would not fit waits until it does. The waiting is done in slices
of at most a second so that a cancelled job stops promptly, and a wait that
would outlast the job fails cleanly instead of sleeping on.

Everything that leaves this process goes through one function, _post_json,
so a test can replace it and nothing reaches the internet. Nothing here
logs or returns the key, the address, the headers or the raw reply: every
failure becomes a short sentence, a code, and at most the HTTP status
number.
"""
import json
import threading
import time
import urllib.error
import urllib.request
from collections import deque

from app.core.config import settings

# The OpenAI compatible chat completions endpoint.
API_URL = "https://api.groq.com/openai/v1/chat/completions"

NOT_CONFIGURED = "provider_not_configured"
RATE_LIMITED = "rate_limited"
UNAVAILABLE = "provider_unavailable"
REFUSED = "provider_refused"
UNREADABLE = "provider_unreadable"

MESSAGES = {
    NOT_CONFIGURED: (
        "The backup summarizer has no key or model set, so it cannot run."
    ),
    RATE_LIMITED: (
        "The backup summarizer is rate limited at the moment. Try again "
        "shortly."
    ),
    UNAVAILABLE: "The backup summarizer could not be reached.",
    REFUSED: "The backup summarizer refused the request.",
    UNREADABLE: "The backup summarizer sent an answer that could not be read.",
}

# Said when the pacing wait would run past what the job has left.
WAIT_TOO_LONG = (
    "The backup summarizer is rate limited, and waiting for its allowance "
    "would take longer than this job has left. Try again in a minute."
)

MAX_BODY_BYTES = 8 * 1024 * 1024

# Never wait longer than this on a rate limit, whatever the reply asks for.
RETRY_AFTER_CEILING = 60.0
RETRY_AFTER_DEFAULT = 5.0

# How many times a rate limit is waited out before giving up.
MAX_RATE_RETRIES = 3

DEFAULT_MAX_TOKENS = 500

# The pacing window, and the longest this module ever sleeps in one go.
WINDOW_SECONDS = 60.0
SLICE_SECONDS = 1.0

# Four characters to a token, the same estimate the chunker uses.
CHARS_PER_TOKEN = 4


class GroqError(RuntimeError):
    """A clean failure, with a code and a sentence safe to show."""

    def __init__(self, code: str, retryable: bool, message: str | None = None):
        self.code = code
        self.retryable = retryable
        self.message = message or MESSAGES.get(code, MESSAGES[UNAVAILABLE])
        super().__init__(self.message)


def model_name() -> str:
    """The configured model. There is deliberately no default."""
    return str(settings.groq_model or "").strip()


def configured() -> bool:
    """Whether both a key and a model have been named."""
    key = settings.groq_api_key.get_secret_value().strip()
    return bool(key) and bool(model_name())


def _with_status(sentence: str, status: int) -> str:
    """The same sentence, with the status number and nothing else.

    No address, no header and no part of the body ever joins it: a number
    is all a reader needs to tell "wrong model" from "service down".
    """
    return f"{sentence.rstrip('.')} (HTTP {int(status)})."


# ------------------------------------------------------------- the pacing

_window: deque = deque()
_pace_lock = threading.Lock()


def _now() -> float:
    """The clock the pacing uses. Replaced in tests."""
    return time.monotonic()


def _sleep(seconds: float) -> None:
    """The wait the pacing uses. Replaced in tests."""
    time.sleep(seconds)


def tokens_per_minute() -> int:
    """The allowance. Zero or less turns the pacing off entirely."""
    try:
        return int(settings.groq_tokens_per_minute)
    except (TypeError, ValueError):
        return 0


def estimate_tokens(prompt: str, max_tokens: int) -> int:
    """What one call will cost: the prompt plus the answer it allows for."""
    return len(prompt) // CHARS_PER_TOKEN + max(0, int(max_tokens))


def clear_window() -> None:
    """Forget what has been sent. Used between tests."""
    with _pace_lock:
        _window.clear()


def _prune(at: float) -> None:
    while _window and at - _window[0][0] >= WINDOW_SECONDS:
        _window.popleft()


def window_total(at: float | None = None) -> int:
    """How many tokens were sent inside the last sixty seconds."""
    moment = _now() if at is None else at
    with _pace_lock:
        _prune(moment)
        return sum(tokens for _, tokens in _window)


def _hold(seconds: float, guard=None) -> None:
    """Wait, in slices, stopping early if the job cannot afford it.

    `guard` is called before every slice. It raises if the job has been
    cancelled or has run out of time, and returns the seconds the job has
    left, or None when there is no limit.
    """
    left = max(0.0, float(seconds))
    while left > 0.0:
        if guard is not None:
            remaining = guard()
            if remaining is not None and left > remaining:
                raise GroqError(RATE_LIMITED, True, WAIT_TOO_LONG)
        piece = min(SLICE_SECONDS, left)
        _sleep(piece)
        left -= piece


def _until_free(at: float, needed: int) -> float:
    """How long until `needed` tokens have rolled out of the window."""
    freed = 0
    for stamp, tokens in _window:
        freed += tokens
        if freed >= needed:
            return max(WINDOW_SECONDS - (at - stamp), 0.01)
    return max(WINDOW_SECONDS, 0.01)


def reserve(cost: int, guard=None) -> None:
    """Wait until this call fits in the allowance, then record it.

    Nothing is ever sent that would put more than the allowance into any
    sixty second stretch, with one unavoidable exception: a single call
    whose own estimate is over the whole allowance would otherwise wait
    for ever, so it is let through alone, on an empty window, and its
    real cost is recorded so the next call waits the full minute.
    """
    limit = tokens_per_minute()
    if limit <= 0:
        return
    cost = max(0, int(cost))

    with _pace_lock:
        while True:
            at = _now()
            _prune(at)
            used = sum(tokens for _, tokens in _window)
            if not _window or used + cost <= limit:
                _window.append((at, cost))
                return
            _hold(_until_free(at, used + cost - limit), guard)


# ------------------------------------------------------------- the network


def _post_json(body: dict, timeout: float) -> tuple[int, bytes, dict]:
    """The only call that leaves this process.

    Returns the status, the body and the reply headers. A test replaces
    this function, so no other code here needs to know about the network.
    """
    key = settings.groq_api_key.get_secret_value()
    outgoing = urllib.request.Request(
        API_URL,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "scholix-api",
        },
    )

    try:
        with urllib.request.urlopen(outgoing, timeout=timeout) as response:
            return (
                int(response.status),
                response.read(MAX_BODY_BYTES),
                dict(response.headers),
            )
    except urllib.error.HTTPError as error:
        # A status is still an answer; generate() decides what it means.
        try:
            payload = error.read(MAX_BODY_BYTES)
        except Exception:
            payload = b""
        return int(error.code), payload, dict(error.headers or {})
    except TimeoutError:
        raise GroqError(UNAVAILABLE, True) from None
    except urllib.error.URLError as error:
        if isinstance(error.reason, TimeoutError):
            raise GroqError(UNAVAILABLE, True) from None
        raise GroqError(UNAVAILABLE, True) from None
    except OSError:
        raise GroqError(UNAVAILABLE, True) from None


def _request_body(prompt: str, max_tokens: int, json_mode: bool) -> dict:
    body: dict = {
        "model": model_name(),
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0,
        "max_tokens": max_tokens,
    }
    if json_mode:
        body["response_format"] = {"type": "json_object"}
    return body


def _about_response_format(payload: bytes) -> bool:
    """Whether a 400 is complaining about JSON mode.

    The body is only looked at, never logged or returned.
    """
    try:
        text = payload.decode("utf-8", "replace")
    except Exception:
        return False
    return "response_format" in text


def _retry_after(headers: dict) -> float:
    """How long the reply asked us to wait, inside our own ceiling."""
    raw = None
    for name, value in (headers or {}).items():
        if str(name).strip().casefold() == "retry-after":
            raw = value
            break
    try:
        seconds = float(str(raw).strip())
    except (TypeError, ValueError):
        seconds = RETRY_AFTER_DEFAULT
    if seconds < 0:
        seconds = 0.0
    return min(seconds, RETRY_AFTER_CEILING)


def _content(payload: bytes) -> str:
    """The text of the first choice, or a plain failure."""
    try:
        loaded = json.loads(payload.decode("utf-8", "replace"))
    except ValueError:
        raise GroqError(UNREADABLE, False) from None
    if not isinstance(loaded, dict):
        raise GroqError(UNREADABLE, False)
    choices = loaded.get("choices")
    if not isinstance(choices, list) or not choices:
        raise GroqError(UNREADABLE, False)
    first = choices[0]
    message = first.get("message") if isinstance(first, dict) else None
    text = message.get("content") if isinstance(message, dict) else None
    if not isinstance(text, str) or not text.strip():
        raise GroqError(UNREADABLE, False)
    return text


def generate(
    prompt: str,
    timeout: float,
    max_tokens: int = DEFAULT_MAX_TOKENS,
    guard=None,
) -> str:
    """One answer from the backup provider.

    Every attempt is paced first, so the allowance is respected whatever
    the reply turns out to be. JSON mode is asked for; if the API refuses
    that particular key the call is made once more without it, since the
    validator checks the answer either way. A rate limit is waited out up
    to three times and then given up on, retryable.
    """
    if not configured():
        raise GroqError(NOT_CONFIGURED, False)

    json_mode = True
    retries = 0

    while True:
        reserve(estimate_tokens(prompt, max_tokens), guard)

        status, payload, headers = _post_json(
            _request_body(prompt, max_tokens, json_mode), timeout
        )

        if status == 200:
            return _content(payload)

        if status == 400 and json_mode and _about_response_format(payload):
            json_mode = False
            continue

        if status == 429:
            if retries >= MAX_RATE_RETRIES:
                raise GroqError(RATE_LIMITED, True)
            retries += 1
            _hold(_retry_after(headers), guard)
            continue

        if status in (400, 401, 403, 404, 413, 422):
            # Nothing a retry would change.
            raise GroqError(
                REFUSED, False, _with_status(MESSAGES[REFUSED], status)
            )

        raise GroqError(
            UNAVAILABLE, True, _with_status(MESSAGES[UNAVAILABLE], status)
        )
