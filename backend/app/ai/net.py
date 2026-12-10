"""The only outbound calls the AI package makes, and the guards on them.

Two rules are enforced here rather than at each call site: the address
must be on this computer, and no system proxy is ever consulted. Error
messages never carry the address, the payload or a model name.
"""
import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from urllib.parse import urlsplit

# The only hosts a local service may live on.
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})

MAX_BODY_BYTES = 16 * 1024 * 1024


class LocalOnlyError(RuntimeError):
    """The call was refused before anything left this process."""


class ServiceUnavailable(RuntimeError):
    """The local service could not be reached or did not answer usefully."""


class ServiceTimeout(ServiceUnavailable):
    """The local service was reached but answered too slowly.

    A subclass, so every caller that catches ServiceUnavailable still
    catches a timeout exactly as before; only a caller that wants to tell
    the two apart needs to name this one.
    """


@dataclass(frozen=True)
class Reply:
    status: int
    body: bytes


def require_loopback(url: str) -> None:
    """Refuse any address that is not on this computer."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https"):
        raise LocalOnlyError("local services must be plain http on this computer")
    host = (parts.hostname or "").strip().lower()
    if host not in LOOPBACK_HOSTS:
        raise LocalOnlyError("local services must be on a loopback address")


def require_local_model(name: str) -> None:
    """Refuse a model name that asks for someone else's computer."""
    if not isinstance(name, str) or not name.strip():
        raise LocalOnlyError("a model name is required")
    if "cloud" in name.casefold():
        raise LocalOnlyError("only models on this computer may be used")


# ProxyHandler({}) empties the proxy table, so a system or environment
# proxy is never used for a local service.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def request(
    url: str,
    method: str = "GET",
    payload: object = None,
    timeout: float = 10.0,
) -> Reply:
    """One call to a local service, whatever its status code."""
    require_loopback(url)

    data = None
    headers = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"

    outgoing = urllib.request.Request(
        url, data=data, method=method, headers=headers
    )

    try:
        with _opener.open(outgoing, timeout=timeout) as response:
            return Reply(int(response.status), response.read(MAX_BODY_BYTES))
    except urllib.error.HTTPError as error:
        # A status is still an answer; the caller decides what it means.
        try:
            body = error.read(MAX_BODY_BYTES)
        except Exception:
            body = b""
        return Reply(int(error.code), body)
    except TimeoutError:
        raise ServiceTimeout("the local service did not answer in time") from None
    except urllib.error.URLError as error:
        if isinstance(error.reason, TimeoutError):
            raise ServiceTimeout(
                "the local service did not answer in time"
            ) from None
        raise ServiceUnavailable("the local service could not be reached") from None
    except OSError:
        raise ServiceUnavailable("the local service could not be reached") from None


def as_json(reply: Reply) -> dict:
    """The reply as an object, or a plain failure."""
    try:
        loaded = json.loads(reply.body.decode("utf-8", "replace"))
    except ValueError:
        raise ServiceUnavailable("the local service sent an unreadable reply") from None
    if not isinstance(loaded, dict):
        raise ServiceUnavailable("the local service sent an unexpected reply")
    return loaded
