"""Dedicated PostgreSQL connection and privilege boundaries for gameplay data.

ROLE: isolate runtime, fencing, event-consumer, and migration database credentials.
FLOW: load the dedicated PostgreSQL URL -> create a role-bound engine/session ->
apply startup privilege checks to the runtime and fencer identities.
LEVELS: L1 = database-enforced single-writer authority; L2 = trusted commit and
fencing boundary; L3 = connection factories, role checks, and session scopes.
STATUS: PARTIAL — separate runtime/fencer connection paths and startup privilege
checks exist. The fencer identity executes exact fence and Local Control Plane
SECURITY DEFINER procedures; deployment provisioning and independent verification remain open. Event consumers use a separate restricted login with Inbox and append-only domain-projection grants.
NEXT: verify provisioned login/component roles, effective privileges, and credential
isolation against the target PostgreSQL instance.
LIMITS: this module does not provision PostgreSQL roles, install migrations, or prove
that the deployed Gateway cannot access runtime/fencer credentials. Migration
connections are a separate administrative boundary and must not be used by runtime.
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
GAMEPLAY_EVENT_CONSUMER_DATABASE_URL_ENV = "KNOWCRAFT_GAMEPLAY_EVENT_CONSUMER_DATABASE_URL"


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
                    COALESCE(
                        (SELECT rolcreaterole FROM pg_roles WHERE rolname = session_user),
                        true
                    ),
                    COALESCE(
                        (SELECT rolbypassrls FROM pg_roles WHERE rolname = session_user),
                        true
                    ),
                    COALESCE(has_schema_privilege(session_user, 'public', 'CREATE'), true),
                    pg_has_role(session_user, %s, 'MEMBER'),
                    EXISTS (
                        SELECT 1
                          FROM pg_class c
                          JOIN pg_namespace n ON n.oid = c.relnamespace
                         WHERE n.nspname = 'public'
                           AND c.relname IN (
                               'gameplay_ownership_fences', 'gameplay_region_states',
                               'gameplay_command_receipts', 'gameplay_domain_events',
                               'gameplay_outbox', 'gameplay_ownership_transitions',
                               'gameplay_player_actor_directory', 'gameplay_actor_region_transfers',
                               'gameplay_headquarters_assignment_reports',
                               'gameplay_headquarters_assignment_report_conflicts',
                               'gameplay_local_owner_grants'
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
                        OR has_table_privilege(session_user, 'public.gameplay_local_owner_grants', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_local_owner_grants', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_local_owner_grants', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_local_owner_grants', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_fences', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_region_states', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_command_receipts', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_domain_events', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_outbox', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_ownership_transitions', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_local_owner_grants', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_player_actor_directory', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_player_actor_directory', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_player_actor_directory', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_player_actor_directory', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_player_actor_directory', 'TRIGGER')
                        OR has_table_privilege(session_user, 'public.gameplay_actor_region_transfers', 'INSERT')
                        OR has_table_privilege(session_user, 'public.gameplay_actor_region_transfers', 'UPDATE')
                        OR has_table_privilege(session_user, 'public.gameplay_actor_region_transfers', 'DELETE')
                        OR has_table_privilege(session_user, 'public.gameplay_actor_region_transfers', 'TRUNCATE')
                        OR has_table_privilege(session_user, 'public.gameplay_actor_region_transfers', 'TRIGGER')
                        OR has_any_column_privilege(session_user, 'public.gameplay_player_actor_directory', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_player_actor_directory', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_actor_region_transfers', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_actor_region_transfers', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_ownership_fences', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_ownership_fences', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_region_states', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_region_states', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_command_receipts', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_command_receipts', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_domain_events', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_domain_events', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_outbox', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_outbox', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_ownership_transitions', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_ownership_transitions', 'UPDATE')
                        OR has_any_column_privilege(session_user, 'public.gameplay_local_owner_grants', 'INSERT')
                        OR has_any_column_privilege(session_user, 'public.gameplay_local_owner_grants', 'UPDATE')
                    ),
                    EXISTS (
                        SELECT 1
                          FROM pg_auth_members m
                          JOIN pg_roles member_role ON member_role.oid = m.member
                          JOIN pg_roles granted_role ON granted_role.oid = m.roleid
                         WHERE member_role.rolname = session_user
                           AND granted_role.rolname <> %s
                    )
                """,
                (role_name, role_name, role_name),
            )
            (
                role_is_set, login_is_superuser, login_can_create_role,
                login_bypasses_rls, login_can_create_public, login_has_role,
                login_owns_tables, login_has_direct_write_privileges, login_has_extra_roles,
            ) = cursor.fetchone()
        finally:
            cursor.close()
        if (
            not role_is_set or login_is_superuser or login_can_create_role
            or login_bypasses_rls or login_can_create_public or not login_has_role
            or login_owns_tables or login_has_direct_write_privileges
            or login_has_extra_roles
        ):
            raise RuntimeError(
                f"{environment_name} must use a non-superuser login without "
                f"CREATEROLE or BYPASSRLS, with no CREATE privilege on public, not an "
                f"owner/member of an authoritative table owner, and with no direct "
                f"authoritative DML grants or extra role memberships; it must be a "
                f"member only of {role_name!r}"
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
    """Separate engine for trusted fence install/revoke and local grant lifecycle procedures."""
    return _create_role_engine(
        GAMEPLAY_FENCER_DATABASE_URL_ENV, "knowcraft_gameplay_fencer"
    )


@lru_cache(maxsize=1)
def get_gameplay_event_consumer_engine() -> Engine:
    """Separate, non-authoritative DB identity for transactional Inbox consumers."""
    engine = _create_role_engine(
        GAMEPLAY_EVENT_CONSUMER_DATABASE_URL_ENV,
        "knowcraft_gameplay_event_consumer",
    )

    @event.listens_for(engine, "connect")
    def verify_no_authoritative_gameplay_access(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute(
                """
                SELECT EXISTS (
                    SELECT 1
                      FROM pg_class c
                      JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE n.nspname = 'public'
                       AND c.relname IN (
                           'gameplay_ownership_fences', 'gameplay_region_states',
                           'gameplay_command_receipts', 'gameplay_domain_events',
                           'gameplay_outbox', 'gameplay_ownership_transitions',
                           'gameplay_player_actor_directory', 'gameplay_actor_region_transfers',
                           'gameplay_command_reconciliations', 'gameplay_coordinator_signing_keys',
                           'gameplay_local_owner_grants'
                       )
                       AND (
                           has_table_privilege(session_user, c.oid, 'SELECT')
                           OR has_table_privilege(session_user, c.oid, 'INSERT')
                           OR has_table_privilege(session_user, c.oid, 'UPDATE')
                           OR has_table_privilege(session_user, c.oid, 'DELETE')
                           OR has_table_privilege(session_user, c.oid, 'TRUNCATE')
                           OR has_table_privilege(session_user, c.oid, 'TRIGGER')
                           OR has_any_column_privilege(session_user, c.oid, 'SELECT')
                           OR has_any_column_privilege(session_user, c.oid, 'INSERT')
                           OR has_any_column_privilege(session_user, c.oid, 'UPDATE')
                       )
                )
                """
            )
            has_authoritative_access = bool(cursor.fetchone()[0])
        finally:
            cursor.close()
        if has_authoritative_access:
            raise RuntimeError(
                f"{GAMEPLAY_EVENT_CONSUMER_DATABASE_URL_ENV} must not access "
                "authoritative gameplay tables"
            )
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute(
                """
                SELECT
                    bool_and(to_regclass('public.' || projection.table_name) IS NOT NULL),
                    bool_and(has_table_privilege(
                        session_user, 'public.' || projection.table_name, 'SELECT'
                    )),
                    bool_and(has_table_privilege(
                        session_user, 'public.' || projection.table_name, 'INSERT'
                    )),
                    bool_or(has_table_privilege(
                        session_user, 'public.' || projection.table_name, 'UPDATE'
                    )),
                    bool_or(has_table_privilege(
                        session_user, 'public.' || projection.table_name, 'DELETE'
                    )),
                    bool_or(has_table_privilege(
                        session_user, 'public.' || projection.table_name, 'TRUNCATE'
                    )),
                    bool_or(has_table_privilege(
                        session_user, 'public.' || projection.table_name, 'TRIGGER'
                    )),
                    bool_or(has_any_column_privilege(
                        session_user, 'public.' || projection.table_name, 'UPDATE'
                    )),
                    bool_or(pg_has_role(
                        session_user,
                        (SELECT relowner FROM pg_class
                          WHERE oid=to_regclass('public.' || projection.table_name)),
                        'MEMBER'
                    ))
                  FROM (VALUES
                    ('gameplay_headquarters_assignment_reports'),
                    ('gameplay_headquarters_assignment_report_conflicts')
                  ) AS projection(table_name)
                """
            )
            (
                projection_tables_exist, can_select, can_insert, can_update,
                can_delete, can_truncate, can_trigger, has_column_update,
                is_projection_owner,
            ) = cursor.fetchone()
        finally:
            cursor.close()
        if (
            not projection_tables_exist or not can_select or not can_insert
            or can_update or can_delete or can_truncate or can_trigger
            or has_column_update or is_projection_owner
        ):
            raise RuntimeError(
                f"{GAMEPLAY_EVENT_CONSUMER_DATABASE_URL_ENV} must have only "
                "SELECT/INSERT access to the append-only Headquarters assignment "
                "report projections and must not own them"
            )

    return engine


@lru_cache(maxsize=1)
def get_gameplay_event_consumer_session_factory() -> sessionmaker[Session]:
    return sessionmaker(
        bind=get_gameplay_event_consumer_engine(),
        autoflush=False,
        expire_on_commit=False,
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



@contextmanager
def gameplay_event_consumer_session() -> Iterator[Session]:
    """Yield one consumer transaction shared by Inbox dedupe and projection writes."""
    session = get_gameplay_event_consumer_session_factory()()
    try:
        with session.begin():
            yield session
    finally:
        session.close()
