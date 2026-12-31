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

from sqlalchemy import Engine, create_engine, event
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
    engine = create_engine(
        _configured_url(environment_name),
        pool_pre_ping=True,
        isolation_level="READ COMMITTED",
        # SET ROLE at connection startup ensures the login's other inherited
        # privileges cannot silently widen this component's database authority.
        connect_args={"options": f"-c role={role_name}"},
    )

    @event.listens_for(engine, "connect")
    def verify_database_principal(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute(
                """
                SELECT
                    current_user = %s,
                    COALESCE(
                        (SELECT rolsuper FROM pg_roles WHERE rolname = session_user),
                        true
                    ),
                    pg_has_role(session_user, %s, 'MEMBER'),
                    EXISTS (
                        SELECT 1
                          FROM pg_class c
                          JOIN pg_namespace n ON n.oid = c.relnamespace
                         WHERE n.nspname = 'public'
                           AND c.relname IN (
                               'gameplay_ownership_fences', 'gameplay_region_states',
                               'gameplay_command_receipts', 'gameplay_domain_events',
                               'gameplay_outbox', 'gameplay_ownership_transitions'
                           )
                           AND pg_has_role(session_user, c.relowner, 'MEMBER')
                    ),
                    (
                        has_table_privilege(session_user, 'public.gameplay_ownership_fences', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_fences', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_fences', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_fences', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_region_states', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_region_states', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_region_states', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_region_states', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_command_receipts', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_command_receipts', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_command_receipts', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_command_receipts', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_domain_events', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_domain_events', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_domain_events', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_domain_events', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_outbox', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_outbox', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_outbox', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_outbox', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_transitions', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_transitions', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_transitions', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_transitions', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_fences', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_region_states', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_command_receipts', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_domain_events', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_outbox', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_transitions', 'TRIGGER')
                    )
                """,
                (role_name, role_name),
            )
            (
                role_is_set, login_is_superuser, login_has_role,
                login_owns_tables, login_has_direct_write_privileges,
            ) = cursor.fetchone()
        finally:
            cursor.close()
        if (
            not role_is_set or login_is_superuser or not login_has_role
            or login_owns_tables or login_has_direct_write_privileges
        ):
            raise RuntimeError(
                f"{environment_name} must use a non-superuser login that is not an "
                f"owner/member of an authoritative table owner and has no direct "
                f"authoritative DML grants; it must be a member of {role_name!r}"
            )

    return engine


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
