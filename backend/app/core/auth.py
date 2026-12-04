from functools import lru_cache

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient
from jwt.exceptions import (
    InvalidTokenError,
    PyJWKClientConnectionError,
    PyJWKClientError,
)

from app.core.config import settings

ALLOWED_PARTIES = {"http://localhost:3000"}

ALGORITHMS = ["RS256"]
REQUIRED_CLAIMS = ["exp", "nbf", "iss", "sub"]
LEEWAY_SECONDS = 5

_UNAUTHENTICATED = {"WWW-Authenticate": "Bearer"}

bearer_scheme = HTTPBearer(auto_error=False)


def _unauthorized() -> HTTPException:
    """401 with no detail about why verification failed."""
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing authentication credentials",
        headers=_UNAUTHENTICATED,
    )


def _unavailable() -> HTTPException:
    """503 for misconfiguration or an unreachable JWKS endpoint."""
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Authentication service unavailable",
    )


@lru_cache
def jwks_client() -> PyJWKClient:
    """Return a cached JWKS client for the configured Clerk issuer."""
    if not settings.clerk_issuer:
        raise _unavailable()

    url = settings.clerk_issuer.rstrip("/") + "/.well-known/jwks.json"
    return PyJWKClient(url, headers={"User-Agent": "scholix-api"})


def verify_session_token(token: str) -> str:
    """Verify a Clerk session token and return its `sub` claim.

    Raises HTTPException(401) if the token cannot be trusted, or
    HTTPException(503) if the issuer is unconfigured or JWKS is unreachable.
    """
    try:
        signing_key = jwks_client().get_signing_key_from_jwt(token)
    except PyJWKClientConnectionError:
        raise _unavailable() from None
    except PyJWKClientError:
        # Unknown key id, malformed header, or no usable key in the set.
        raise _unauthorized() from None
    except InvalidTokenError:
        raise _unauthorized() from None

    try:
        payload = jwt.decode(
            token,
            signing_key.key,
            algorithms=ALGORITHMS,
            issuer=settings.clerk_issuer,
            leeway=LEEWAY_SECONDS,
            options={
                "require": REQUIRED_CLAIMS,
                "verify_signature": True,
                "verify_exp": True,
                "verify_nbf": True,
                "verify_iss": True,
                # Clerk session tokens carry no audience by default; `aud`
                # is not part of the required claims for this API.
                "verify_aud": False,
            },
        )
    except InvalidTokenError:
        raise _unauthorized() from None

    azp = payload.get("azp")
    if azp is not None and azp not in ALLOWED_PARTIES:
        raise _unauthorized()

    sub = payload.get("sub")
    if not isinstance(sub, str) or not sub:
        raise _unauthorized()

    return sub


def get_current_clerk_user_id(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> str:
    """FastAPI dependency returning the Clerk user id of the caller."""
    if credentials is None or not credentials.credentials:
        raise _unauthorized()

    return verify_session_token(credentials.credentials)
