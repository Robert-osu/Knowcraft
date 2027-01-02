"""HTTP API for nickname/password accounts and optional email recovery."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import os
import smtplib
import ssl
import uuid
from email.message import EmailMessage

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .database import get_identity_db, get_identity_engine
from .security import digest_secret, hash_password, new_secret, normalize_email, normalize_nickname, verify_password

router = APIRouter(prefix="/api/identity", tags=["identity"])
SESSION_COOKIE = "knowcraft_session"
CSRF_COOKIE = "knowcraft_csrf"
SESSION_DAYS = 30
TOKEN_MINUTES = 30


class RegistrationInput(BaseModel):
    nickname: str = Field(min_length=3, max_length=24)
    password: str = Field(min_length=12, max_length=128)
    email: str | None = Field(default=None, max_length=320)

    @field_validator("nickname")
    @classmethod
    def validate_nickname(cls, value: str) -> str:
        return normalize_nickname(value)[0]

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str) -> str:
        if len(value) < 12 or len(value) > 128:
            raise ValueError("Пароль должен содержать от 12 до 128 символов")
        return value

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str | None) -> str | None:
        return normalize_email(value) if value else None


class LoginInput(BaseModel):
    nickname: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class EmailInput(BaseModel):
    email: str = Field(min_length=5, max_length=320)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        return normalize_email(value)


class TokenInput(BaseModel):
    token: str = Field(min_length=20, max_length=200)


class PasswordResetInput(TokenInput):
    password: str = Field(min_length=12, max_length=128)

    @field_validator("password")
    @classmethod
    def validate_password(cls, value: str) -> str:
        if len(value) < 12 or len(value) > 128:
            raise ValueError("Пароль должен содержать от 12 до 128 символов")
        return value


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _client_key(request: Request) -> str:
    # Do not trust X-Forwarded-For here; configure a trusted proxy boundary separately.
    address = request.client.host if request.client else "unknown"
    return hashlib.sha256(address.encode("utf-8")).hexdigest()


def _rate_limit(scope: str, key: str, limit: int, window_seconds: int) -> None:
    key_hash = hashlib.sha256(key.encode("utf-8")).hexdigest()
    with get_identity_engine().begin() as connection:
        count = connection.execute(text("""
        INSERT INTO identity.rate_limits (scope, key_hash, window_started_at, attempt_count)
        VALUES (:scope, :key_hash, clock_timestamp(), 1)
        ON CONFLICT (scope, key_hash) DO UPDATE SET
          window_started_at = CASE
            WHEN identity.rate_limits.window_started_at <= clock_timestamp() - make_interval(secs => :window_seconds)
            THEN clock_timestamp() ELSE identity.rate_limits.window_started_at END,
          attempt_count = CASE
            WHEN identity.rate_limits.window_started_at <= clock_timestamp() - make_interval(secs => :window_seconds)
            THEN 1 ELSE identity.rate_limits.attempt_count + 1 END
        RETURNING attempt_count
    """), {"scope": scope, "key_hash": key_hash, "window_seconds": window_seconds}).scalar_one()
    if count > limit:
        raise HTTPException(status_code=429, detail="Слишком много попыток. Попробуй позже.")


def _cookie_options() -> dict:
    secure = os.getenv("KNOWCRAFT_IDENTITY_COOKIE_SECURE", "true").strip().lower() not in {"0", "false", "no"}
    return {"secure": secure, "httponly": True, "samesite": "strict", "path": "/"}


def _issue_session(db: Session, response: Response, user_id: str) -> None:
    raw_session = new_secret()
    csrf = new_secret()
    db.execute(text("""
        INSERT INTO identity.sessions (session_id, user_id, token_hash, csrf_token_hash, expires_at, created_at)
        VALUES (:session_id, :user_id, :token_hash, :csrf_hash, :expires_at, :created_at)
    """), {
        "session_id": str(uuid.uuid4()), "user_id": user_id,
        "token_hash": digest_secret(raw_session), "csrf_hash": digest_secret(csrf),
        "expires_at": _now() + timedelta(days=SESSION_DAYS), "created_at": _now(),
    })
    options = _cookie_options()
    response.set_cookie(SESSION_COOKIE, raw_session, max_age=SESSION_DAYS * 86400, **options)
    response.set_cookie(CSRF_COOKIE, csrf, max_age=SESSION_DAYS * 86400,
                        secure=options["secure"], httponly=False, samesite="strict", path="/")


def _require_csrf(request: Request, db: Session, session_id: str) -> None:
    cookie = request.cookies.get(CSRF_COOKIE, "")
    header = request.headers.get("X-CSRF-Token", "")
    if not cookie or not header or not hmac.compare_digest(cookie, header):
        raise HTTPException(status_code=403, detail="CSRF-проверка не пройдена")
    stored = db.execute(text("SELECT csrf_token_hash FROM identity.sessions WHERE session_id=:id"),
                        {"id": session_id}).scalar_one_or_none()
    if not stored or not hmac.compare_digest(digest_secret(header), stored):
        raise HTTPException(status_code=403, detail="CSRF-проверка не пройдена")


def _current_account(request: Request, db: Session = Depends(get_identity_db)) -> dict:
    raw = request.cookies.get(SESSION_COOKIE, "")
    if not raw:
        raise HTTPException(status_code=401, detail="Требуется вход в аккаунт")
    row = db.execute(text("""
        SELECT u.user_id::text AS user_id, u.nickname, u.email, u.email_verified_at,
               p.player_id::text AS player_id, s.session_id::text AS session_id
          FROM identity.sessions s
          JOIN identity.users u ON u.user_id=s.user_id
          JOIN identity.players p ON p.user_id=u.user_id
         WHERE s.token_hash=:token_hash AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
           AND u.status='active'
    """), {"token_hash": digest_secret(raw)}).mappings().first()
    if not row:
        raise HTTPException(status_code=401, detail="Сессия недействительна или истекла")
    return dict(row)


def _smtp_ready() -> bool:
    return bool(os.getenv("KNOWCRAFT_IDENTITY_SMTP_HOST", "").strip()
                and os.getenv("KNOWCRAFT_IDENTITY_SMTP_FROM", "").strip()
                and os.getenv("KNOWCRAFT_IDENTITY_PUBLIC_URL", "").strip())


def _send_email(recipient: str, subject: str, body: str) -> None:
    host = os.getenv("KNOWCRAFT_IDENTITY_SMTP_HOST", "").strip()
    sender = os.getenv("KNOWCRAFT_IDENTITY_SMTP_FROM", "").strip()
    public_url = os.getenv("KNOWCRAFT_IDENTITY_PUBLIC_URL", "").strip().rstrip("/")
    if not host or not sender or not public_url:
        raise HTTPException(status_code=503, detail="Восстановление по email пока не настроено на сервере")
    message = EmailMessage()
    message["From"] = sender
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body.replace("{{PUBLIC_URL}}", public_url))
    port = int(os.getenv("KNOWCRAFT_IDENTITY_SMTP_PORT", "587"))
    username = os.getenv("KNOWCRAFT_IDENTITY_SMTP_USERNAME", "").strip()
    password = os.getenv("KNOWCRAFT_IDENTITY_SMTP_PASSWORD", "")
    try:
        if os.getenv("KNOWCRAFT_IDENTITY_SMTP_SSL", "false").lower() in {"1", "true", "yes"}:
            with smtplib.SMTP_SSL(host, port, timeout=10, context=ssl.create_default_context()) as client:
                if username:
                    client.login(username, password)
                client.send_message(message)
        else:
            with smtplib.SMTP(host, port, timeout=10) as client:
                client.ehlo()
                client.starttls(context=ssl.create_default_context())
                client.ehlo()
                if username:
                    client.login(username, password)
                client.send_message(message)
    except (OSError, smtplib.SMTPException) as exc:
        raise HTTPException(status_code=503, detail="Не удалось отправить письмо. Попробуй позже.") from exc


def _store_email_token(db: Session, user_id: str, email: str | None, purpose: str) -> str:
    raw = new_secret()
    db.execute(text("""
        INSERT INTO identity.email_tokens (token_id, user_id, email, purpose, token_hash, expires_at, created_at)
        VALUES (:id, :user_id, :email, :purpose, :token_hash, :expires_at, :created_at)
    """), {"id": str(uuid.uuid4()), "user_id": user_id, "email": email, "purpose": purpose,
          "token_hash": digest_secret(raw), "expires_at": _now() + timedelta(minutes=TOKEN_MINUTES),
          "created_at": _now()})
    return raw


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(payload: RegistrationInput, request: Request, response: Response,
             db: Session = Depends(get_identity_db)):
    _rate_limit("register-ip", _client_key(request), 5, 3600)
    nickname, nickname_key = normalize_nickname(payload.nickname)
    email = normalize_email(payload.email) if payload.email else None
    user_id = str(uuid.uuid4())
    player_id = str(uuid.uuid4())
    try:
        db.execute(text("""
            INSERT INTO identity.users (user_id, nickname, nickname_key, password_hash, email, status, created_at)
            VALUES (:user_id, :nickname, :nickname_key, :password_hash, :email, 'active', :created_at)
        """), {"user_id": user_id, "nickname": nickname, "nickname_key": nickname_key,
              "password_hash": hash_password(payload.password), "email": email, "created_at": _now()})
        db.execute(text("INSERT INTO identity.players (player_id, user_id, created_at) VALUES (:player_id,:user_id,:created_at)"),
                   {"player_id": player_id, "user_id": user_id, "created_at": _now()})
        _issue_session(db, response, user_id)
        email_sent = False
        if email and _smtp_ready():
            token = _store_email_token(db, user_id, email, "verify_email")
            # Optional mail delivery is attempted without making email a registration prerequisite.
            db.info.setdefault("identity_mail", []).append((email, "Подтверждение email в Knowcraft",
                "Подтверди адрес, открыв ссылку: {{PUBLIC_URL}}/game#identity_action=verify-email&token=" + token))
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Этот никнейм или email уже занят") from exc
    mails = db.info.pop("identity_mail", [])
    for mail in mails:
        try:
            _send_email(*mail)
            email_sent = True
        except HTTPException:
            # Registration and login remain usable when optional mail delivery is unavailable.
            email_sent = False
    return {"user_id": user_id, "player_id": player_id, "nickname": nickname,
            "email": email, "email_verified": False, "email_verification_sent": email_sent}


@router.post("/login")
def login(payload: LoginInput, request: Request, response: Response,
         db: Session = Depends(get_identity_db)):
    try:
        nickname_key = normalize_nickname(payload.nickname)[1]
    except ValueError:
        nickname_key = payload.nickname.strip().casefold()
    _rate_limit("login-ip", _client_key(request), 20, 900)
    _rate_limit("login-name-ip", _client_key(request) + ":" + nickname_key, 10, 900)
    row = db.execute(text("""
        SELECT user_id::text AS user_id, password_hash, status FROM identity.users
         WHERE nickname_key=:nickname_key
    """), {"nickname_key": nickname_key}).mappings().first()
    valid = verify_password(row["password_hash"] if row else None, payload.password)
    if not row or not valid or row["status"] != "active":
        raise HTTPException(status_code=401, detail="Неверный никнейм или пароль")
    db.execute(text("UPDATE identity.users SET last_login_at=:now WHERE user_id=:id"),
               {"now": _now(), "id": row["user_id"]})
    _issue_session(db, response, row["user_id"])
    return {"authenticated": True}


@router.get("/me")
def me(account: dict = Depends(_current_account)):
    return {"user_id": account["user_id"], "player_id": account["player_id"],
            "nickname": account["nickname"], "email": account["email"],
            "email_verified": account["email_verified_at"] is not None}


@router.post("/logout")
def logout(request: Request, response: Response, account: dict = Depends(_current_account),
           db: Session = Depends(get_identity_db)):
    _require_csrf(request, db, account["session_id"])
    db.execute(text("UPDATE identity.sessions SET revoked_at=:now WHERE session_id=:id"),
               {"now": _now(), "id": account["session_id"]})
    response.delete_cookie(SESSION_COOKIE, path="/", secure=_cookie_options()["secure"], httponly=True, samesite="strict")
    response.delete_cookie(CSRF_COOKIE, path="/", secure=_cookie_options()["secure"], httponly=False, samesite="strict")
    return {"authenticated": False}


@router.post("/email")
def set_email(payload: EmailInput, request: Request, account: dict = Depends(_current_account),
             db: Session = Depends(get_identity_db)):
    _require_csrf(request, db, account["session_id"])
    email = normalize_email(payload.email)
    try:
        db.execute(text("UPDATE identity.email_tokens SET consumed_at=:now WHERE user_id=:id AND consumed_at IS NULL"),
                   {"now": _now(), "id": account["user_id"]})
        db.execute(text("UPDATE identity.users SET email=:email, email_verified_at=NULL WHERE user_id=:id"),
                   {"email": email, "id": account["user_id"]})
        token = _store_email_token(db, account["user_id"], email, "verify_email")
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="Этот email уже используется") from exc
    if _smtp_ready():
        _send_email(email, "Подтверждение email в Knowcraft",
                    "Подтверди адрес: {{PUBLIC_URL}}/game#identity_action=verify-email&token=" + token)
        sent = True
    else:
        sent = False
    return {"email": email, "email_verified": False, "verification_sent": sent}


@router.post("/email/verify")
def verify_email(payload: TokenInput, db: Session = Depends(get_identity_db)):
    row = db.execute(text("""
        SELECT token_id::text AS token_id, user_id::text AS user_id, email
          FROM identity.email_tokens
         WHERE token_hash=:token_hash AND purpose='verify_email'
           AND consumed_at IS NULL AND expires_at > clock_timestamp()
         FOR UPDATE
    """), {"token_hash": digest_secret(payload.token)}).mappings().first()
    if not row:
        raise HTTPException(status_code=400, detail="Ссылка недействительна или устарела")
    changed = db.execute(text("UPDATE identity.users SET email_verified_at=:now WHERE user_id=:id AND email=:email"),
                         {"now": _now(), "id": row["user_id"], "email": row["email"]})
    if changed.rowcount != 1:
        raise HTTPException(status_code=400, detail="Ссылка недействительна или устарела")
    db.execute(text("UPDATE identity.email_tokens SET consumed_at=:now WHERE token_id=:id"),
               {"now": _now(), "id": row["token_id"]})
    return {"email_verified": True}


@router.post("/password/forgot", status_code=202)
def forgot_password(payload: EmailInput, request: Request, db: Session = Depends(get_identity_db)):
    _rate_limit("password-reset-ip", _client_key(request), 5, 3600)
    email = normalize_email(payload.email)
    _rate_limit("password-reset-email-ip", _client_key(request) + ":" + email, 3, 3600)
    if not _smtp_ready():
        raise HTTPException(status_code=503, detail="Восстановление по email пока не настроено на сервере")
    row = db.execute(text("""
        SELECT user_id::text AS user_id FROM identity.users
         WHERE email=:email AND email_verified_at IS NOT NULL AND status='active'
    """), {"email": email}).mappings().first()
    if row:
        token = _store_email_token(db, row["user_id"], email, "password_reset")
        db.info.setdefault("identity_mail", []).append((email, "Восстановление доступа к Knowcraft",
            "Для смены пароля открой: {{PUBLIC_URL}}/game#identity_action=reset-password&token=" + token))
    mails = db.info.pop("identity_mail", [])
    for mail in mails:
        _send_email(*mail)
    return {"message": "Если для этого адреса есть подтверждённый аккаунт, письмо для восстановления отправлено."}


@router.post("/password/reset")
def reset_password(payload: PasswordResetInput, response: Response, db: Session = Depends(get_identity_db)):
    row = db.execute(text("""
        SELECT token_id::text AS token_id, user_id::text AS user_id
          FROM identity.email_tokens
         WHERE token_hash=:token_hash AND purpose='password_reset'
           AND consumed_at IS NULL AND expires_at > clock_timestamp()
         FOR UPDATE
    """), {"token_hash": digest_secret(payload.token)}).mappings().first()
    if not row:
        raise HTTPException(status_code=400, detail="Ссылка недействительна или устарела")
    db.execute(text("UPDATE identity.users SET password_hash=:password_hash WHERE user_id=:id"),
               {"password_hash": hash_password(payload.password), "id": row["user_id"]})
    db.execute(text("UPDATE identity.sessions SET revoked_at=:now WHERE user_id=:id AND revoked_at IS NULL"),
               {"now": _now(), "id": row["user_id"]})
    db.execute(text("UPDATE identity.email_tokens SET consumed_at=:now WHERE user_id=:id AND consumed_at IS NULL"),
               {"now": _now(), "id": row["user_id"]})
    response.delete_cookie(SESSION_COOKIE, path="/", secure=_cookie_options()["secure"], httponly=True, samesite="strict")
    response.delete_cookie(CSRF_COOKIE, path="/", secure=_cookie_options()["secure"], httponly=False, samesite="strict")
    return {"password_reset": True, "authenticated": False}



@router.api_route(
    "/session/check",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    include_in_schema=False,
)
def check_session_for_gateway(
    request: Request,
    response: Response,
    account: dict = Depends(_current_account),
):
    """Ory Oathkeeper cookie_session introspection endpoint.

    Oathkeeper forwards the original request method and Cookie header here.
    Only the opaque session cookie is accepted; client identity headers and
    actor_id values are never consulted.
    """
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    return {
        "subject": account["user_id"],
        "extra": {
            "player_id": account["player_id"],
            "session_id": account["session_id"],
        },
    }
