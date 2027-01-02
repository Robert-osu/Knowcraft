"""Identity normalization, Argon2id password handling, and opaque tokens."""
from __future__ import annotations

import hashlib
import secrets
import unicodedata

from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

PASSWORD_HASHER = PasswordHasher(
    time_cost=3, memory_cost=65536, parallelism=2, hash_len=32, salt_len=16, type=Type.ID,
)
# A real Argon2id hash keeps unknown-account login attempts on the same expensive path.
_DUMMY_PASSWORD_HASH = PASSWORD_HASHER.hash("Knowcraft dummy credential; never a valid account password")


def normalize_nickname(value: str) -> tuple[str, str]:
    display = unicodedata.normalize("NFC", value).strip()
    key = display.casefold()
    if not 3 <= len(display) <= 24:
        raise ValueError("Никнейм должен содержать от 3 до 24 символов")
    if any(not (char.isalnum() or char in "_-") for char in display):
        raise ValueError("В никнейме разрешены только буквы, цифры, _ и -")
    return display, key


def normalize_email(value: str) -> str:
    email = unicodedata.normalize("NFC", value).strip().casefold()
    if len(email) > 320 or email.count("@") != 1:
        raise ValueError("Укажи корректный email")
    local, domain = email.rsplit("@", 1)
    if not local or not domain or "." not in domain or any(ch.isspace() for ch in email):
        raise ValueError("Укажи корректный email")
    return email


def hash_password(password: str) -> str:
    if len(password) < 12 or len(password) > 128:
        raise ValueError("Пароль должен содержать от 12 до 128 символов")
    return PASSWORD_HASHER.hash(password)


def verify_password(encoded: str | None, password: str) -> bool:
    candidate = encoded or _DUMMY_PASSWORD_HASH
    try:
        valid = PASSWORD_HASHER.verify(candidate, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        valid = False
    return bool(valid and encoded)


def new_secret() -> str:
    return secrets.token_urlsafe(32)


def digest_secret(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()
