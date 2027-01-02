# Server Deployment Baseline

Status: **Accepted architecture decision**  
Scope: initial deployment topology and the supported growth path for the Knowcraft server runtime.

## Decision

Knowcraft starts on **one ordinary Linux server**. The initial deployment uses PostgreSQL as its transactional gameplay database. The application runtime and database may run on the same machine at this stage.

The architecture must support adding servers later without redesigning Region ownership, command contracts, persistence interfaces, or the authoritative commit boundary.

## PostgreSQL gameplay database configuration

The gameplay persistence connection is configured independently from the existing application database:

- Set `KNOWCRAFT_GAMEPLAY_DATABASE_URL` to a PostgreSQL URL (for example, `postgresql+psycopg://USER:PASSWORD@HOST:5432/knowcraft_gameplay`).
- Install dependencies from `requirements.txt`; the gameplay adapter uses psycopg 3.
- Apply the dedicated schema with `alembic -c gameplay_alembic.ini upgrade head`.
- The gameplay engine is created lazily and has no SQLite fallback. Missing or non-PostgreSQL configuration fails when gameplay persistence is first used.
- The existing `app/database.py` connection remains separate; this change does not migrate learning data or local Control Plane metadata.

The initial schema is persistence groundwork only. It does not enable authoritative gameplay commits until the database-side capability/proof checks, fence-serialized transaction, and Scheduler integration are implemented and verified.

## Initial single-server deployment

- One Linux host runs the Knowcraft server runtime and PostgreSQL.
- PostgreSQL is the selected gameplay database from the beginning.
- The local Control Plane/runtime scaffold remains local; it is not represented as a distributed consensus service.
- Do not deploy Patroni or etcd solely to operate a single database host.
- Backups and restore procedures are required operational safeguards, but they do not provide high availability.
- A single host is a single failure domain. Hardware/host failure can make the game unavailable until recovery.

## Growth path

When additional physical servers are introduced:

1. Keep PostgreSQL as the gameplay database and preserve the existing transactional persistence contract.
2. Evaluate and adopt a ready-made PostgreSQL HA stack, with **Patroni + etcd** as the current preferred candidate. This is a future deployment choice, not an installed or production-validated configuration.
3. Introduce a separate consensus-backed Control Plane for distributed membership, placement, and Region ownership.
4. Add game servers and Workers independently of database ownership.
5. Enable automated failover only after the selected topology demonstrates the required durability and fencing guarantees.

The exact point at which HA is introduced depends on availability requirements and the actual number/failure domains of the available machines. Do not assume that adding a second application server automatically creates a safe PostgreSQL HA cluster.

## Invariants that do not change with deployment size

- One active authoritative Owner per ownership unit.
- Coordinator and Worker roles do not gain database commit authority.
- Authoritative state, command outcome/receipt, durable domain events, and outbox records must be committed atomically.
- Stale Owner commits must be rejected by the authoritative database boundary using monotonically increasing fencing epochs.
- A new distributed Owner is not write-active until the newer fencing epoch is installed at the database commit boundary and the Control Plane has finalized the handoff.
- One-server deployment does not claim hardware HA, distributed consensus, or failover safety that has not been implemented and verified.

## Explicitly deferred

- Patroni deployment and PostgreSQL replica topology.
- etcd quorum and failure-domain placement.
- Automated PostgreSQL promotion/failover and former-primary fencing.
- Distributed consensus-backed Control Plane implementation.
- Multi-server Region placement and migration.

These are scale-out tasks. They must use established components where suitable; Knowcraft should not implement its own PostgreSQL HA controller or Raft implementation.

## Relationship to other architecture documents

This decision defines the initial deployment topology. The detailed ownership handoff, database fencing, trusted commit boundary, and safety gates remain specified in [distributed-world-runtime-design.md](distributed-world-runtime-design.md). The ordered implementation map is [server-runtime-implementation-roadmap.md](server-runtime-implementation-roadmap.md).

## Implementation gap: single-host startup

The current application composition in `app/main.py` still requires
`KNOWCRAFT_ETCD_ENDPOINT` and constructs `EtcdV3ControlPlaneClient` whenever
multiplayer gameplay is enabled. This is a source-level mismatch with the
single-host baseline above, not a requirement to deploy etcd on the first host.
The local placement directory is not itself an ownership-grant provider.

Before declaring the single-host deployment ready, provide a local implementation
of the ownership-grant contract and select it explicitly in application composition.
It must preserve the existing PostgreSQL fencing, lease, epoch, capability and
atomic commit contracts; do not substitute placement metadata for a grant or
bypass the authoritative commit boundary. Keep the etcd adapter available for the
future distributed topology. No automatic fallback from an unavailable etcd service
to local ownership is permitted.

Status: **planned, not implemented**. The current multiplayer source requires etcd;
no single-host ownership adapter or deployment verification is claimed. Multiple
players on one game server do not require cross-server Region routing; remote-owner
routing remains a separate scale-out task.
