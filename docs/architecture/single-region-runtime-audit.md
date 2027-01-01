# Single-Region runtime audit and vertical-slice plan

Branch reviewed: `feature/railway-postgres-pgsodium`.

Database state verified separately in the isolated Railway test environment:
Alembic revision `0014_headquarters_assignment_reports`; 13 application tables
plus `alembic_version`. The migration Runner's read-only post-migration checks
reported all application tables owned by the migration owner, no unpinned
`SECURITY DEFINER` functions, no PUBLIC CREATE on `public`, and the expected
`pgcrypto`/`pgsodium` extensions. This is not a production deployment or a
runtime integration test.

## Relationship to World Creation

The independent World Creation architecture is defined in
[world-creation.md](world-creation.md). It owns world definitions, finite Region
layouts, per-Region generation profiles, deterministic generation, boundary
reconciliation, validation, initial-state persistence, and publication.

The first configured world is 10×10 Regions, each 16×16 tiles (100 Regions,
160×160 tiles). These are configuration values, not constants in Region Runtime.

Region Runtime remains a consumer of a published WorldManifest and persisted
initial Region state. It must not generate, repair, or silently regenerate
Regions. The current audit below concerns the runtime boundary only; it does
not claim that World Creation is implemented.

## Static audit: existing implementation

| Boundary | Source | Status from source review |
| --- | --- | --- |
| Command envelope and identity | `contracts.py` | Implemented: immutable versioned envelope, canonical payload digest/fingerprint, lifecycle vocabulary. Authentication is explicitly outside this type. |
| Fair command scheduling | `scheduler.py` | Implemented locally: bounded queues, per-source DRR, per-tick command/cost/time budgets. Not cluster-wide fairness. |
| Region resource ownership | `resources.py`, `scheduler.py` | Implemented in process: declared read/write capabilities and staged resource replacement. Callback declarations are not a sandbox. |
| Region hosting | `region_runtime.py` | Partial: independent Scheduler/thread per Region, readiness gate, Region-scoped admission, stop/join and diagnostics. |
| Consensus ownership | `etcd_control_plane.py`, `ownership_protocol.py` | Implemented for the current one-server/self-Coordinator path; remote Coordinator capability exchange remains disabled. |
| Database fencing | migrations `0001`–`0011`, `postgres_authoritative_commit.py` | Implemented in source: exact Owner epoch/transition, Coordinator grant metadata, DB-side proof checks, pgsodium verification for remote attestations, lease validation. |
| Atomic command commit | migration `0010`, `0011`, `postgres_authoritative_commit.py` | Implemented in source: fence lock and validation, state-version compare, receipt semantics, state update, domain events and outbox in one DB transaction. |
| Durable ingress/recovery | migrations `0004`, `0012`, `postgres_gameplay_persistence.py`, `scheduler.py` | Partial: durable receipt claim/transition and bounded restore exist; ambiguous EXECUTING receipts require explicit operator reconciliation. |
| Outbox relay | migration `0005`, `postgres_outbox_relay.py` | Implemented as a component; concrete publisher is not injected by the current application builder. |
| Inbox and assignment projection | migrations `0013`–`0014`, `postgres_event_inbox.py`, `headquarters_assignment_consumer.py` | Consumer/projection code exists. The authoritative bot/Headquarters producer is not wired. |
| Region gameplay modules | `region_modules.py` | Composition framework implemented, but `build_region_modules()` currently returns an empty tuple. |
| Application composition | `app/main.py` | Optional PostgreSQL+etcd host is composed in FastAPI lifespan when required env vars are present. It rejects a remote Coordinator. |
| Authenticated command ingress | `app/main.py` and public API routes | Not wired: `app/main.py` contains no call to `submit_command`; the host method expects a trusted server-assigned `source_id` and an explicit ownership epoch. |

## Migration/schema alignment

The ORM models in `gameplay_models.py` cover the seven initial persistence
records created by migration 0001 and the columns added by later migrations:
ownership fence, Region state, command receipt, domain event, outbox, task
assignment, and runtime checkpoint. Migrations 0002–0009 extend the fence,
receipt, event ordering, lease, and transition metadata; 0010 installs the
privileged write procedures and restricted runtime/fencer grants; 0011 wraps
fence install/revoke/commit with PostgreSQL-side Coordinator attestation
verification; 0012 adds operator-only receipt reconciliation; 0013 adds the
restricted Inbox; 0014 adds append-only Headquarters assignment reports and
conflict records.

The final test database contains 13 application tables (including the two
consumer projection tables) plus the Alembic version table. The assignment
report tables are intentionally not ORM-authoritative state and are writable
only by the event-consumer role.

## Gaps before the first real one-Region gameplay slice

1. Register at least one real, versioned gameplay module in
   `build_region_modules()`. No domain command currently reaches the Scheduler
   through the application.
2. Add a trusted ingress adapter that authenticates the caller, derives
   `source_id` from server-side identity, resolves the Region and current epoch,
   validates the command envelope, and calls `ServerMultiRegionRuntime.submit_command`.
   Never accept client-supplied `source_id` or treat an epoch as authentication.
3. Configure the separate runtime and fencer login URLs. The app builder validates
   the ordinary runtime URL; fence acquisition also needs
   `KNOWCRAFT_GAMEPLAY_FENCER_DATABASE_URL`. Migration credentials must not be
   reused.
4. Configure one etcd-backed Region placement and one Region definition through
   `KNOWCRAFT_REGIONS_JSON`. Keep Owner and Coordinator colocated for this first
   slice; remote Coordinator mode remains disabled.
5. Decide which domain responsibility is the first slice. The module framework
   is deliberately empty; choosing a toy counter or an arbitrary command would
   create a misleading proof of gameplay integration.
6. Keep outbox delivery disabled until a concrete publisher and its consumer
   identity are explicitly configured. Migration 0014's projection is not proof
   that assignment events are being produced.

## First vertical slice acceptance contract

For exactly one Region on one server:

`authenticated ingress -> immutable CommandEnvelope -> bounded per-source
Scheduler admission -> active Owner/Coordinator grant -> PostgreSQL fenced
commit -> durable receipt + Region state + ordered DomainEvent + Outbox`.

The command must be idempotent by (world, source, command) identity. A repeated
identical command returns its original committed result; a reused identity with
different semantics is rejected. A stale Owner epoch or expired lease is rejected
inside PostgreSQL. A failure before commit leaves no partial state/receipt/event/
outbox commit. The local DRR scheduler must preserve per-source fairness under
the configured per-tick budgets.

## Verification boundary

This review is static source inspection plus the already completed migration
Runner's read-only catalog checks. No application runtime, tests, CI, or
production services were started or modified. The first vertical slice must be
reviewed statically before any separately authorized runtime verification.
