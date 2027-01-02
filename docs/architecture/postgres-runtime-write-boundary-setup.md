# PostgreSQL gameplay write-boundary setup

## Read-only preflight

Before installing packages or changing the database, run the repository preflight
on the PostgreSQL host (or a host with the matching PostgreSQL client tools):

```bash
bash scripts/postgres_gameplay_preflight.sh
```

To inspect the target database as a DBA, provide a connection URL through the
environment. The script does not print the URL or password:

```bash
read -rsp "PostgreSQL URL: " KNOWCRAFT_GAMEPLAY_PREFLIGHT_DATABASE_URL
export KNOWCRAFT_GAMEPLAY_PREFLIGHT_DATABASE_URL
echo
bash scripts/postgres_gameplay_preflight.sh
unset KNOWCRAFT_GAMEPLAY_PREFLIGHT_DATABASE_URL
```

The preflight reports OS/package-manager details, PostgreSQL client/server
versions, pgsodium package availability, both `pgcrypto` and `pgsodium`
extension/function availability and migration-principal EXECUTE privileges,
required roles, trusted schema privileges, and current Alembic revision. It is strictly read-only:
it does not install packages, create roles/extensions, alter grants, or run
migrations. Review its output before proceeding with the DBA steps below.

## Independent Gate A verification

After migrations 0009–0014 and the component/login/operator/event-consumer roles have been provisioned,
run the catalog-level verifier using a DBA or read-only audit connection:

```bash
read -rsp "PostgreSQL audit URL: " KNOWCRAFT_GAMEPLAY_GATE_A_DATABASE_URL
export KNOWCRAFT_GAMEPLAY_GATE_A_DATABASE_URL
echo
bash scripts/postgres_gameplay_gate_a_verify.sh
unset KNOWCRAFT_GAMEPLAY_GATE_A_DATABASE_URL
```

The verifier is read-only. It checks the exact Alembic head 0014 and all seven
required Gate A tables, pgsodium verifier, role attributes and memberships,
effective schema/table privileges, absence of PUBLIC CREATE on the trusted
`public` schema, table-owner membership, SECURITY DEFINER/search_path properties
and the common non-privileged procedure owner, verified and legacy function ACLs,
the Coordinator key registry boundary, the isolated Inbox consumer's narrow
grants and lack of authoritative-table access, and the verifier procedure owner's
pgsodium EXECUTE privilege. It exits non-zero when a required check fails or the
catalog state is incomplete. It does not print the connection URL.

A catalog-level PASS is necessary but not sufficient for production approval:
the deployment still needs an independent review of the migration owner and
role provisioning, key provisioning/revocation evidence, and controlled negative
credential tests proving that runtime/fencer logins cannot write authoritative
tables or invoke unverified entry points. Do not treat the script as a substitute
for those checks.


Run these DBA steps before deploying the runtime configured for migration
`0010_authoritative_write_boundary`.

## Trusted schema

The SECURITY DEFINER procedures pin their search path to
`pg_catalog, public, pg_temp`. The `public` schema must not be writable by
untrusted roles:

```sql
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

Runtime and fencer logins must not regain CREATE on `public` through direct grants
or role membership. Application startup checks this and refuses the connection if
the login can create objects in the trusted schema.

## Component roles

Create the NOLOGIN roles before Alembic runs:

```sql
CREATE ROLE knowcraft_gameplay_runtime NOLOGIN;
CREATE ROLE knowcraft_gameplay_fencer NOLOGIN;
```

After migration 0010, create separate login identities and grant each login exactly
one component role:

```sql
CREATE ROLE knowcraft_gameplay_runtime_login LOGIN PASSWORD '...';
CREATE ROLE knowcraft_gameplay_fencer_login LOGIN PASSWORD '...';

GRANT knowcraft_gameplay_runtime TO knowcraft_gameplay_runtime_login;
GRANT knowcraft_gameplay_fencer TO knowcraft_gameplay_fencer_login;
```

Do not grant either login superuser, CREATEROLE, BYPASSRLS, table ownership,
membership in another role, or direct DML/TRIGGER privileges on authoritative
gameplay tables. Startup rejects logins with superuser, CREATEROLE, or BYPASSRLS
attributes, and also checks effective schema/table privileges and role memberships.
Do not grant the runtime login membership in the fencer role.

## Idempotent event-consumer identity

Migration 0013 adds `gameplay_event_inbox` and a separate NOLOGIN role for
downstream consumers. Create both the component role and its dedicated login before
applying migration 0013; the migration verifies that the login is the sole member:

```sql
CREATE ROLE knowcraft_gameplay_event_consumer NOLOGIN
    NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
CREATE ROLE knowcraft_gameplay_event_consumer_login LOGIN PASSWORD '...';
GRANT knowcraft_gameplay_event_consumer
    TO knowcraft_gameplay_event_consumer_login;
```

Configure `KNOWCRAFT_GAMEPLAY_EVENT_CONSUMER_DATABASE_URL` for the gameplay PostgreSQL database using that login. This is a separate credential/role, not a separate database, and it is not the gameplay runtime, fencer, migration, or operator credential. The
startup connection guard rejects extra role memberships and authoritative-table
write privileges. The consumer role can insert/read Inbox rows and update only
`status` and `processed_at`; it cannot modify event identity/digest fields. It can also SELECT/INSERT the append-only `gameplay_headquarters_assignment_reports` projection and its `gameplay_headquarters_assignment_report_conflicts` audit ledger, but cannot update/delete/truncate either table or own them. Runtime, fencer, and operator roles have no access to either table.
Runtime/fencer/reconciler roles, runtime/fencer logins, and PUBLIC have no Inbox access. The consumer role/login also has no access to authoritative gameplay tables, Coordinator signing keys, or operator reconciliation records.

The first registered domain consumer handles `headquarters.assignment.completed.v1` and `headquarters.assignment.failed.v1`. It writes one terminal bot-assignment report per `(world_id, assignment_id)`; a second distinct terminal event for the same assignment is recorded in the append-only conflict ledger without overwriting the first report. These tables are consumer projections, not the authoritative assignment registry.

A consumer handler and its Inbox marker execute in one transaction on PostgreSQL under the consumer-only role. The handler must write only to that same database transaction; for any
further external effect it writes a consumer-owned outbox record. Direct network,
filesystem, broker, or detached work from the handler is not idempotent and is
forbidden. This provides exactly-once database application per
`(consumer_id, event_id)`, not exactly-once arbitrary external side effects.


## World Creation publisher identity (migration 0015)

Before applying migration `0015_world_creation_publication`, create the separate
NOLOGIN component role:

```sql
CREATE ROLE knowcraft_world_publisher NOLOGIN
    NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
```

Migration 0015 grants this role SELECT/INSERT on the immutable World version,
Region artifact, and publication relations. Migration 0016 adds the immutable
Region-layer relation and grants the same SELECT/INSERT boundary to the publisher
and SELECT-only access to gameplay Runtime. Both migrations grant the existing
`knowcraft_gameplay_runtime` role SELECT only. Neither role receives
UPDATE/DELETE/TRUNCATE on those relations. The publisher must use a dedicated
login that is not a member of gameplay runtime, fencer, reconciler, or migration
roles. Do not reuse the migration owner credential or expose publisher credentials
to the gameplay runtime.

The current `PostgresWorldRepository` accepts an explicitly configured SQLAlchemy
Engine; application-lifespan construction and publisher credential wiring are
not yet implemented. The repository is not callable through the runtime/fencer
database factories. Do not apply migrations 0015–0016 until the new component role
exists. Neither migration has been applied or independently verified.

## Migration identity

Run Alembic with `KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL` using the non-superuser
owner of all authoritative gameplay tables; that migration identity also needs
`CREATE` on the `public` schema. Runtime and fencer logins must not have `CREATE`
there. Runtime uses
`KNOWCRAFT_GAMEPLAY_DATABASE_URL`; fence lifecycle uses
`KNOWCRAFT_GAMEPLAY_FENCER_DATABASE_URL`. Never reuse the migration URL for either
application connection.

## Ambiguous command reconciliation

Migration 0012 adds an audited, operator-only resolution procedure for durable
command receipts left in `EXECUTING`. It deliberately does not run during Region
startup and does not replay commands automatically.

Before applying migration 0012, the DBA must create a dedicated NOLOGIN group role
and grant it only to a designated operator login (never to runtime or fencer):

```sql
CREATE ROLE knowcraft_gameplay_reconciler NOLOGIN
    NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
GRANT knowcraft_gameplay_reconciler TO <dedicated_operator_login>;
```

Apply migration 0012 using the migration identity. The migration fails closed if
the role is missing or has login/superuser/CREATEROLE/BYPASSRLS privileges.
The operator login must use a separate credential and must not be a member of
the runtime or fencer roles.

First inspect the ambiguous receipt and its fingerprint using an authorized
read-only DBA query. A visible `EXECUTING` receipt proves that the atomic
PostgreSQL state/receipt/event/outbox transaction did not commit: if it had
committed, the receipt would be `COMPLETED` in that same transaction. It does
**not** prove that a handler performed no external side effect outside the
transaction. Such effects are forbidden by the command contract, but each
handler must be audited before retry is approved.

Only after that review, invoke the operator script with the dedicated operator
connection. It records the database login, decision, reason, identity, and
fingerprint in `gameplay_command_reconciliations` in the same transaction as
the status change:

```bash
read -rsp "Operator PostgreSQL URL: " KNOWCRAFT_GAMEPLAY_RECONCILER_DATABASE_URL
export KNOWCRAFT_GAMEPLAY_RECONCILER_DATABASE_URL
echo
bash scripts/postgres_reconcile_command.sh \
  <world_id> <source_id> <command_id> <semantic_fingerprint> REQUEUE \
  "Reviewed handler boundary and confirmed no external effects can be repeated"
unset KNOWCRAFT_GAMEPLAY_RECONCILER_DATABASE_URL
```

Use `FAIL` instead of `REQUEUE` when the command must not run again. A
`REQUEUE` decision changes only the durable receipt to `QUEUED`; normal Region
startup then restores it through the bounded Scheduler queue. A `FAIL` decision
makes it terminal. The procedure accepts only a matching `EXECUTING` receipt
and uses a row lock plus fingerprint compare, so duplicate or stale decisions
fail closed.

The runtime and fencer roles cannot execute the reconciliation procedure or read
the audit table. The dedicated operator role can read the audit table but cannot
insert/update/delete audit rows directly; audit writes happen only inside the
SECURITY DEFINER procedure. Keep the operator credential outside application
configuration and secret stores used by runtime workloads.

## PostgreSQL-side Ed25519 verification

Coordinator signatures are verified by the ready-made `pgsodium` extension
(libsodium Ed25519), inside the SECURITY DEFINER fence/commit procedures. This
keeps the cryptographic primitive out of application code while preserving the
existing Python canonical-payload format.

Install a `pgsodium` package built for the exact PostgreSQL major version (pgsodium 3.x requires PostgreSQL 14+) and ensure its libsodium dependency is available. As a DBA, install the extension in
the gameplay database before running migration 0011:

```sql
CREATE EXTENSION pgsodium;
```

The migration checks for
`pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)` and fails closed if it
is unavailable. The migration/procedure owner must have EXECUTE on that function:

```sql
GRANT EXECUTE ON FUNCTION pgsodium.crypto_sign_verify_detached(bytea, bytea, bytea)
TO <migration_owner>;
```

After migration 0011, provision each trusted Coordinator public key through the
DBA/migration-owner connection. The key is the raw 32-byte Ed25519 public key,
hex-encoded for this SQL example:

```sql
INSERT INTO public.gameplay_coordinator_signing_keys
    (coordinator_id, key_id, public_key)
VALUES
    ('coordinator-a', 'coordinator-a-2026-01',
     decode('<64-hex-character-public-key>', 'hex'));
```

The table is not readable or writable by runtime/fencer roles. To revoke a key,
set `revoked_at`; to rotate, insert a new key ID, switch the issuer, then revoke
the old key after outstanding grants have expired. Keep key IDs immutable and
never reuse them for different public keys.

Remote Coordinator grants must include the signed attestation. The existing
single-process mode where Owner and Coordinator are the same server remains
allowed without a detached signature; cross-server grants fail closed unless a
matching, non-revoked public key is provisioned in PostgreSQL. Migration 0011
routes fence install, fence revoke, and authoritative commit through verified
wrappers; the previous procedures are no longer executable by runtime/fencer
roles directly.


## First domain consumer — Headquarters assignment reports

The application constructs the local Outbox-to-Inbox publisher explicitly:

```python
from app.game_runtime import (
    ServerMultiRegionRuntime,
    create_headquarters_assignment_report_publisher,
)

publisher = create_headquarters_assignment_report_publisher()
runtime = ServerMultiRegionRuntime(
    world_id="...",
    postgres_committer=committer,
    authority_provider=authority_provider,
    outbox_publisher=publisher,
)
```

Configure `KNOWCRAFT_GAMEPLAY_EVENT_CONSUMER_DATABASE_URL` with the restricted
consumer login before constructing the publisher. The relay publishes outside the
Owner transaction. The consumer transaction inserts the Inbox identity, validates
the immutable event, inserts the append-only report row (or a conflict-audit row
if a terminal report already exists), and marks the Inbox row processed before
commit. A failure at any point rolls back the Inbox and projection writes together. Relay acknowledgement occurs only after the consumer transaction commits.

The event aggregate_id must equal payload.assignment_id. The payload contains
`assignment_id`, `base_id`, `bot_id`, `task_type`, `status`, and optional
object `result`; failed reports additionally require `error_code`. The producer
must emit the matching versioned event type. No real producer is wired yet; the
consumer is registered and injectable, while assignment-event emission from the
authoritative bot/Headquarters workflow remains a separate integration task.


## Railway candidate PostgreSQL image

The isolated Railway image candidate lives in
**deploy/railway-postgres-gate-a/**. It layers the Railway SSL-enabled PostgreSQL
image with the PostgreSQL contrib package and the matching pgsodium Debian
package from the signed PIGSTY repository. The build derives the PostgreSQL major
version from pg_config, holds the existing server/client packages during APT
dependency resolution, and fails unless both extension control files and the
pgsodium shared library are present with all reported dynamic dependencies
resolved. The build prints `ldd` output for diagnosis; it does not require a
particular `libsodium` SONAME to appear in that output, because package-managed
or static linkage can make that assumption invalid.

Build and validate it only as a separate Railway test service with a new empty
Volume. The default base image is PostgreSQL 18; do not use it against an
existing data directory unless that directory is confirmed to be PostgreSQL 18
and its Railway volume mount path matches the image. The selected Railway
SSL-enabled image expects its volume at /var/lib/postgresql/data; follow the
actual image entrypoint contract rather than assuming the mount path from the
PostgreSQL major version. Changing the image major version is not a database
upgrade.

The included init SQL creates only pgcrypto and pgsodium during first
initialization of an empty data directory. It does not run Alembic migrations,
create Knowcraft roles, alter grants, or provision Coordinator public keys.
For an already initialized database, extension creation is a separate DBA
operation and must not be inferred from a successful image build.

See **deploy/railway-postgres-gate-a/README.md** for Railway service configuration,
the read-only SQL smoke check, and the explicit boundary between image
validation and Gate A approval. A passing image build proves package/library
availability only; it does not prove the database role boundary or Gate A.
