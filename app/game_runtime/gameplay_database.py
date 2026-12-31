"""Dedicated PostgreSQL connection boundaries for authoritative gameplay data.

The ordinary runtime connection is forced into the read-mostly runtime role. A
separate fencing credential is required for Control Plane grant installation and
revocation. Neither role receives direct DML on authoritative tables.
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
GAMEPLAY_FENCER_DATABASE_URL_ENV = "KNOWCRAFT_GAMEPLAY_FENCER_DATABASE_URL"


def _configured_url(environment_name: str) -> URL:
    raw_url = os.getenv(environment_name, "").strip()
    if not raw_url:
        raise RuntimeError(
            f"{environment_name} must point to the PostgreSQL gameplay database"
        )
    try:
        url = make_url(raw_url)
    except Exception as exc:
        raise RuntimeError(f"{environment_name} is not a valid SQLAlchemy URL") from exc

    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    if url.drivername != "postgresql+psycopg":
        raise RuntimeError(
            f"{environment_name} must use PostgreSQL with the psycopg 3 driver"
        )
    return url


def _create_role_engine(environment_name: str, role_name: str) -> Engine:
    return create_engine(
        _configured_url(environment_name),
        pool_pre_ping=True,
        isolation_level="READ COMMITTED",
        # SET ROLE at connection startup ensures the login's other inherited
        # privileges cannot silently widen this component's database authority.
        connect_args={"options": f"-c role={role_name}"},
    )


@lru_cache(maxsize=1)
def get_gameplay_engine() -> Engine:
    """Engine for receipt lifecycle, authoritative commits, reads, and outbox."""
    return _create_role_engine(
        GAMEPLAY_DATABASE_URL_ENV, "knowcraft_gameplay_runtime"
    )


@lru_cache(maxsize=1)
def get_gameplay_fencer_engine() -> Engine:
    """Separate engine for trusted Control Plane fence install/revoke operations."""
    return _create_role_engine(
        GAMEPLAY_FENCER_DATABASE_URL_ENV, "knowcraft_gameplay_fencer"
    )


@lru_cache(maxsize=1)
def get_gameplay_session_factory() -> sessionmaker[Session]:
    return sessionmaker(
        bind=get_gameplay_engine(),
        autoflush=False,
        expire_on_commit=False,
    )


@lru_cache(maxsize=1)
def get_gameplay_fencer_session_factory() -> sessionmaker[Session]:
    return sessionmaker(
        bind=get_gameplay_fencer_engine(),
        autoflush=False,
        expire_on_commit=False,
    )


@contextmanager
def gameplay_session() -> Iterator[Session]:
    """Yield one transaction-scoped runtime session and always close it."""
    session = get_gameplay_session_factory()()
    try:
        with session.begin():
            yield session
    finally:
        session.close()


@contextmanager
def gameplay_fencer_session() -> Iterator[Session]:
    """Yield one transaction-scoped Control Plane fencing session."""
    session = get_gameplay_fencer_session_factory()()
    try:
        with session.begin():
            yield session
    finally:
        session.close()
