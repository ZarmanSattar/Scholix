"""The Groq backup provider: a manual, clearly labelled alternative.

This is never chosen automatically. It runs only when SUMMARY_PROVIDER is
set to "groq" in the environment, and it refuses to run at all unless both
a key and a model have been named.

Everything that leaves this process goes through one function, _post_json,
so a test can replace it and nothing reaches the internet. Nothing here
logs or returns the key, the address, the headers or the raw reply: every
failure becomes a short sentence and a code.
"""
import json
import time
import urllib.error
import urllib.request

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

MAX_BODY_BYTES = 8 * 1024 * 1024

# Never wait longer than this on a rate limit, whatever the reply asks for.
RETRY_AFTER_CEILING = 20.0
RETRY_AFTER_DEFAULT = 5.0

DEFAULT_MAX_TOKENS = 1200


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
    prompt: str, timeout: float, max_tokens: int = DEFAULT_MAX_TOKENS
) -> str:
    """One answer from the backup provider.

    JSON mode is asked for; if the API refuses that particular key the call
    is made once more without it, since the validator checks the answer
    either way. A rate limit is waited out once and then given up on.
    """
    if not configured():
        raise GroqError(NOT_CONFIGURED, False)

    json_mode = True
    waited = False

    while True:
        status, payload, headers = _post_json(
            _request_body(prompt, max_tokens, json_mode), timeout
        )

        if status == 200:
            return _content(payload)

        if status == 400 and json_mode and _about_response_format(payload):
            json_mode = False
            continue

        if status == 429:
            if waited:
                raise GroqError(RATE_LIMITED, True)
            waited = True
            time.sleep(_retry_after(headers))
            continue

        if status in (400, 401, 403, 404, 413, 422):
            # Nothing a retry would change.
            raise GroqError(REFUSED, False)

        raise GroqError(UNAVAILABLE, True)
