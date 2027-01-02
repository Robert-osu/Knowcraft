"""Restricted PostgreSQL connection boundary for account identity."""
from __future__ import annotations

from contextlib import contextmanager
from functools import lru_cache
import os
from typing import Iterator

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

IDENTITY_DATABASE_URL_ENV = "KNOWCRAFT_IDENTITY_DATABASE_URL"
IDENTITY_ROLE = "knowcraft_identity_app"
_IDENTITY_TABLES = (
    "identity.users", "identity.players", "identity.sessions",
    "identity.email_tokens", "identity.rate_limits",
)


def _database_url():
    raw = os.getenv(IDENTITY_DATABASE_URL_ENV, "").strip()
    if not raw:
        raise RuntimeError(f"{IDENTITY_DATABASE_URL_ENV} must point to the PostgreSQL identity database")
    try:
        url = make_url(raw)
    except Exception as exc:
        raise RuntimeError(f"{IDENTITY_DATABASE_URL_ENV} is not a valid SQLAlchemy URL") from exc
    if url.drivername == "postgresql":
        url = url.set(drivername="postgresql+psycopg")
    if url.drivername != "postgresql+psycopg":
        raise RuntimeError(f"{IDENTITY_DATABASE_URL_ENV} must use PostgreSQL with psycopg 3")
    return url


@lru_cache(maxsize=1)
def get_identity_engine() -> Engine:
    engine = create_engine(
        _database_url(), pool_pre_ping=True, isolation_level="READ COMMITTED",
        connect_args={"options": f"-c role={IDENTITY_ROLE}"},
    )

    @event.listens_for(engine, "connect")
    def verify_identity_principal(connection, _record) -> None:
        cursor = connection.cursor()
        try:
            cursor.execute(
                """
                SELECT
                    current_user = %s,
                    COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = session_user), true),
                    COALESCE((SELECT rolcreaterole FROM pg_roles WHERE rolname = session_user), true),
                    COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = session_user), true),
                    pg_has_role(session_user, %s, 'MEMBER'),
                    has_schema_privilege(session_user, 'identity', 'USAGE'),
                    has_schema_privilege(session_user, 'public', 'CREATE'),
                    bool_and(to_regclass(table_name) IS NOT NULL),
                    bool_and(has_table_privilege(session_user, table_name, 'SELECT')),
                    bool_and(has_table_privilege(session_user, table_name, 'INSERT')),
                    bool_and(has_table_privilege(session_user, table_name, 'UPDATE')),
                    bool_and(has_table_privilege(session_user, table_name, 'DELETE')),
                    bool_or(COALESCE(pg_has_role(session_user, owner_oid, 'MEMBER'), false)),
                    EXISTS (
                        SELECT 1 FROM pg_auth_members m
                        JOIN pg_roles member_role ON member_role.oid = m.member
                        JOIN pg_roles granted_role ON granted_role.oid = m.roleid
                        WHERE (member_role.rolname = session_user AND granted_role.rolname <> %s)
                           OR member_role.rolname = %s
                    ),
                    EXISTS (
                        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public'
                          AND c.relname IN ('gameplay_ownership_fences','gameplay_region_states',
                              'gameplay_command_receipts','gameplay_domain_events','gameplay_outbox',
                              'gameplay_ownership_transitions','gameplay_command_reconciliations',
                              'gameplay_coordinator_signing_keys','gameplay_event_inbox',
                              'world_creation_versions','world_creation_region_artifacts',
                              'world_creation_region_layers')
                          AND (has_table_privilege(session_user,c.oid,'SELECT')
                            OR has_table_privilege(session_user,c.oid,'INSERT')
                            OR has_table_privilege(session_user,c.oid,'UPDATE')
                            OR has_table_privilege(session_user,c.oid,'DELETE')
                            OR has_table_privilege(session_user,c.oid,'TRIGGER'))
                    )
                FROM (VALUES
                    ('identity.users'), ('identity.players'), ('identity.sessions'),
                    ('identity.email_tokens'), ('identity.rate_limits')
                ) AS required(table_name)
                LEFT JOIN LATERAL (SELECT c.relowner AS owner_oid
                    FROM pg_class c WHERE c.oid = to_regclass(required.table_name)) owners ON true
                """,
                (IDENTITY_ROLE, IDENTITY_ROLE, IDENTITY_ROLE, IDENTITY_ROLE),
            )
            row = cursor.fetchone()
        finally:
            cursor.close()
        if not row or not row[0] or row[1] or row[2] or row[3] or not row[4] or not row[5] \
                or row[6] or not row[7] or not row[8] or not row[9] or not row[10] or not row[11] \
                or row[12] or row[13] or row[14]:
            raise RuntimeError(
                f"{IDENTITY_DATABASE_URL_ENV} must use a non-superuser login belonging only "
                f"to {IDENTITY_ROLE!r}, with identity schema DML and no gameplay-table access "
                "or identity-table ownership"
            )

    return engine


@lru_cache(maxsize=1)
def get_identity_session_factory() -> sessionmaker[Session]:
    return sessionmaker(bind=get_identity_engine(), autoflush=False, expire_on_commit=False)


@contextmanager
def identity_session() -> Iterator[Session]:
    session = get_identity_session_factory()()
    try:
        with session.begin():
            yield session
    finally:
        session.close()


def get_identity_db():
    with identity_session() as session:
        yield session
