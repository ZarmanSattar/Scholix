"""The single outbound HTTP call used by the search package.

Other modules must call this as ``http.fetch(...)`` so the whole network
layer can be replaced in one place. Error messages here never carry the
address, the query or any key.
"""
import urllib.error
import urllib.request
from dataclasses import dataclass
from urllib.parse import urljoin, urlsplit

MAX_BODY_BYTES = 5 * 1024 * 1024
MAX_REDIRECTS = 3

_REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})


@dataclass(frozen=True)
class HttpResponse:
    """One reply. `headers` keys are lowercase."""

    status: int
    body: bytes
    headers: dict


class _PassThrough(urllib.request.HTTPErrorProcessor):
    """Hand every status back to the caller.

    This also disables urllib's automatic redirect following, because the
    redirect handlers are only reached through the error path.
    """

    def http_response(self, request, response):
        return response

    https_response = http_response


_opener = urllib.request.build_opener(_PassThrough)


def _require_https(url: str) -> str:
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        raise OSError("only secure addresses are allowed")
    return parts.hostname


def fetch(url: str, headers: dict, timeout: float) -> HttpResponse:
    """GET `url`, returning the reply whatever its status.

    Raises TimeoutError if the source did not answer in time, and OSError
    for every other failure, including a non-https address, a redirect off
    the original host and an over-large body.
    """
    current = url
    host = _require_https(current)

    for _ in range(MAX_REDIRECTS + 1):
        request = urllib.request.Request(
            current, method="GET", headers=dict(headers)
        )

        try:
            with _opener.open(request, timeout=timeout) as response:
                status = int(response.status)
                body = response.read(MAX_BODY_BYTES + 1)
                reply_headers = {
                    key.lower(): value for key, value in response.headers.items()
                }
        except TimeoutError:
            raise TimeoutError("the source did not answer in time") from None
        except urllib.error.URLError as error:
            if isinstance(error.reason, TimeoutError):
                raise TimeoutError("the source did not answer in time") from None
            raise OSError("the request failed") from None
        except OSError:
            raise OSError("the request failed") from None
        except Exception:
            raise OSError("the request failed") from None

        if len(body) > MAX_BODY_BYTES:
            raise OSError("the reply was too large")

        if status not in _REDIRECT_CODES:
            return HttpResponse(status, body, reply_headers)

        location = reply_headers.get("location")
        if not location:
            return HttpResponse(status, body, reply_headers)

        target = urljoin(current, location)
        parts = urlsplit(target)
        if parts.scheme != "https" or parts.hostname != host:
            raise OSError("the reply redirected somewhere unsafe")
        current = target

    raise OSError("the request was redirected too many times")
