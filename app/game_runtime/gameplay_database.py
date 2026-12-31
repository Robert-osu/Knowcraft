"""Dedicated PostgreSQL connection boundary for authoritative gameplay data.

ROLE: provide the configured PostgreSQL engine and sessions for gameplay persistence.
FLOW: read the dedicated gameplay database URL -> validate PostgreSQL configuration ->
create/reuse the engine and session factory -> provide scoped transactional sessions.
LEVELS: L1 = authoritative gameplay storage architecture; L2 = database connection
boundary; L3 = gameplay engine, URL validation, and session factory.
STATUS: IMPLEMENTED — dedicated PostgreSQL configuration and session boundary exist.
NEXT: maintain schema migration and operational configuration alongside gameplay
schema changes.
LIMITS: application learning-content and local Control Plane metadata storage remain
separate. No SQLite fallback is provided for authoritative gameplay storage.
"""

from __future__ import annotations

from contextlib import contextmanager
from functools import lru_cache
import os
from typing import Iterator

from sqlalchemy import Engine, create_engine
from sqlalchemy.engine import URL, make_url
from sqlalchemy.orm import Session, sessionmaker


GAMEPLAY_DATABASE_URL_ENV = "KNOWCRAFT_GAMEPLAY_DATABASE_URL"


def _configured_url() -> URL:
    raw_url = os.getenv(GAMEPLAY_DATABASE_URL_ENV, "").strip()
    if not raw_url:
        raise RuntimeError(
            f"{GAMEPLAY_DATABASE_URL_ENV} must point to the PostgreSQL gameplay database"
        )
    try:
        url = make_url(raw_url)
    except Exception as exc:
        raise RuntimeError(f"{GAMEPLAY_DATABASE_URL_ENV} is not a valid SQLAlchemy URL") from exc

    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    if url.drivername != "postgresql+psycopg":
        raise RuntimeError(
            f"{GAMEPLAY_DATABASE_URL_ENV} must use PostgreSQL with the psycopg 3 driver"
        )
    return url


@lru_cache(maxsize=1)
def get_gameplay_engine() -> Engine:
    """Create the dedicated PostgreSQL engine lazily; never fall back to SQLite."""
    return create_engine(
        _configured_url(),
        pool_pre_ping=True,
        isolation_level="READ COMMITTED",
        # Force every application connection into the restricted role. The login
        # named in the URL must be a member of this NOLOGIN role; it must not be a
        # schema/table owner or superuser.
        connect_args={"options": "-c role=knowcraft_gameplay_runtime"},
    )


@lru_cache(maxsize=1)
def get_gameplay_session_factory() -> sessionmaker[Session]:
    return sessionmaker(
        bind=get_gameplay_engine(),
        autoflush=False,
        expire_on_commit=False,
    )


@contextmanager
def gameplay_session() -> Iterator[Session]:
    """Yield one transaction-scoped gameplay session and always close it."""
    session = get_gameplay_session_factory()()
    try:
        with session.begin():
            yield session
    finally:
        session.close()
