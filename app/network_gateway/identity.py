"""Verify server-issued credentials at the multiplayer Gateway boundary.

The current browser Gateway authenticates the same-origin HttpOnly Identity session
cookie directly against PostgreSQL through the restricted Identity DB role. Legacy
RS256 token verification helpers remain available for isolated future integrations;
the browser WebSocket path does not depend on a JWT issuer or client identity headers.
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy import text

from app.identity.database import identity_session
from app.identity.security import digest_secret

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa


TOKEN_ISSUER_ENV = "KNOWCRAFT_GATEWAY_TOKEN_ISSUER"
JWKS_PATH_ENV = "KNOWCRAFT_GATEWAY_JWKS_PATH"
TOKEN_AUDIENCE = "knowcraft-network-gateway"
DEFAULT_JWKS_PATH = "/etc/knowcraft/gateway/public-jwks.json"
CLOCK_SKEW_SECONDS = 5
MAX_TOKEN_LIFETIME_SECONDS = 60


class GatewayAuthenticationError(ValueError):
    """Raised when a Gateway identity token is missing, invalid, or expired."""


@dataclass(frozen=True, slots=True)
class AuthenticatedPlayer:
    user_id: str
    player_id: str
    session_id: str
    token_id: str
    expires_at: int


def _b64url_decode(value: str) -> bytes:
    if not isinstance(value, str) or not value:
        raise GatewayAuthenticationError("invalid token encoding")
    try:
        return base64.b64decode(
            value + "=" * (-len(value) % 4), altchars=b"-_", validate=True
        )
    except (binascii.Error, ValueError, TypeError) as exc:
        raise GatewayAuthenticationError("invalid token encoding") from exc


def _json_segment(value: str) -> dict[str, Any]:
    try:
        parsed = json.loads(_b64url_decode(value))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise GatewayAuthenticationError("invalid token JSON") from exc
    if not isinstance(parsed, dict):
        raise GatewayAuthenticationError("invalid token object")
    return parsed


def _load_rsa_key(kid: str, jwks_path: str | None = None) -> rsa.RSAPublicKey:
    path = Path(jwks_path or os.getenv(JWKS_PATH_ENV, DEFAULT_JWKS_PATH))
    try:
        jwks = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise GatewayAuthenticationError("Gateway public JWKS is unavailable") from exc
    keys = jwks.get("keys") if isinstance(jwks, dict) else None
    if not isinstance(keys, list):
        raise GatewayAuthenticationError("Gateway public JWKS is invalid")

    matches = [key for key in keys if isinstance(key, dict) and key.get("kid") == kid]
    if len(matches) != 1:
        raise GatewayAuthenticationError("unknown or ambiguous signing key")
    jwk = matches[0]
    if (
        jwk.get("kty") != "RSA"
        or jwk.get("alg") not in (None, "RS256")
        or jwk.get("use") not in (None, "sig")
        or "d" in jwk
    ):
        raise GatewayAuthenticationError("JWKS must contain a public RS256 signing key")
    try:
        modulus = int.from_bytes(_b64url_decode(jwk["n"]), "big")
        exponent = int.from_bytes(_b64url_decode(jwk["e"]), "big")
        if modulus.bit_length() < 2048 or exponent < 3 or exponent % 2 == 0:
            raise ValueError("RSA key parameters are too weak")
        return rsa.RSAPublicNumbers(exponent, modulus).public_key()
    except (KeyError, ValueError, TypeError) as exc:
        raise GatewayAuthenticationError("invalid RSA public key") from exc


def verify_gateway_token(
    token: str,
    *,
    jwks_path: str | None = None,
    issuer: str | None = None,
    audience: str = TOKEN_AUDIENCE,
    now: int | None = None,
) -> AuthenticatedPlayer:
    """Verify an Oathkeeper RS256 ID token and extract its trusted player identity."""
    if not isinstance(token, str) or len(token) > 16_384:
        raise GatewayAuthenticationError("missing or oversized identity token")
    parts = token.split(".")
    if len(parts) != 3:
        raise GatewayAuthenticationError("malformed identity token")

    header = _json_segment(parts[0])
    claims = _json_segment(parts[1])
    if header.get("alg") != "RS256" or not isinstance(header.get("kid"), str):
        raise GatewayAuthenticationError("unsupported token signing algorithm")

    try:
        signing_input = (parts[0] + "." + parts[1]).encode("ascii", errors="strict")
    except UnicodeEncodeError as exc:
        raise GatewayAuthenticationError("invalid token signing input") from exc
    signature = _b64url_decode(parts[2])
    public_key = _load_rsa_key(header["kid"], jwks_path)
    try:
        public_key.verify(signature, signing_input, padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature as exc:
        raise GatewayAuthenticationError("invalid identity token signature") from exc

    expected_issuer = issuer or os.getenv(TOKEN_ISSUER_ENV, "http://localhost:4455/")
    current_time = int(time.time()) if now is None else int(now)
    token_issuer = claims.get("iss")
    token_audience = claims.get("aud")
    audiences = token_audience if isinstance(token_audience, list) else [token_audience]

    exp = claims.get("exp")
    iat = claims.get("iat")
    nbf = claims.get("nbf", 0)
    if (
        token_issuer != expected_issuer
        or audience not in audiences
        or isinstance(exp, bool) or not isinstance(exp, int)
        or isinstance(iat, bool) or not isinstance(iat, int)
        or isinstance(nbf, bool) or not isinstance(nbf, int)
        or exp <= current_time - CLOCK_SKEW_SECONDS
        or iat > current_time + CLOCK_SKEW_SECONDS
        or nbf > current_time + CLOCK_SKEW_SECONDS
        or exp <= iat
        or exp - iat > MAX_TOKEN_LIFETIME_SECONDS
    ):
        raise GatewayAuthenticationError("identity token claims are invalid or expired")

    user_id = claims.get("sub")
    player_id = claims.get("player_id")
    session_id = claims.get("session_id")
    token_id = claims.get("jti")
    if any(not isinstance(value, str) or not value.strip()
           for value in (user_id, player_id, session_id, token_id)):
        raise GatewayAuthenticationError("identity token is missing required claims")

    return AuthenticatedPlayer(
        user_id=user_id,
        player_id=player_id,
        session_id=session_id,
        token_id=token_id,
        expires_at=exp,
    )


@dataclass(frozen=True, slots=True)
class AuthenticatedSession:
    """Identity resolved from the opaque, HttpOnly Knowcraft session cookie."""

    user_id: str
    player_id: str
    session_id: str
    expires_at: int


def verify_gateway_session(raw_session: str) -> AuthenticatedSession:
    """Resolve an active browser session using the restricted Identity DB role.

    WebSocket browsers cannot attach arbitrary Authorization headers. The same-origin
    HttpOnly cookie is sent automatically, hashed exactly as in the HTTP Identity API,
    and checked against the authoritative session row. No client identity fields are
    accepted and no gameplay database credentials are used for this lookup.
    """
    if not isinstance(raw_session, str) or not 32 <= len(raw_session) <= 512:
        raise GatewayAuthenticationError("Identity session cookie is missing or malformed")

    with identity_session() as db:
        row = db.execute(text("""
            SELECT u.user_id::text AS user_id,
                   p.player_id::text AS player_id,
                   s.session_id::text AS session_id,
                   s.expires_at
              FROM identity.sessions s
              JOIN identity.users u ON u.user_id = s.user_id
              JOIN identity.players p ON p.user_id = u.user_id
             WHERE s.token_hash = :token_hash
               AND s.revoked_at IS NULL
               AND s.expires_at > clock_timestamp()
               AND u.status = 'active'
        """), {"token_hash": digest_secret(raw_session)}).mappings().first()

    if not row:
        raise GatewayAuthenticationError("Identity session is invalid, expired, or revoked")
    expires_at = row["expires_at"]
    if not hasattr(expires_at, "timestamp"):
        raise GatewayAuthenticationError("Identity session expiry is invalid")
    return AuthenticatedSession(
        user_id=row["user_id"],
        player_id=row["player_id"],
        session_id=row["session_id"],
        expires_at=int(expires_at.timestamp()),
    )
