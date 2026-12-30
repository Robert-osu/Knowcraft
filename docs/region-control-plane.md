# Knowcraft Region Control Plane (etcd v3)

## Decision

The distributed Control Plane is an etcd v3 cluster. etcd replicates its KV state
through Raft and provides linearizable transactions and leases. PostgreSQL remains
the separate authoritative gameplay store: it installs the Owner/Coordinator fence
and atomically commits Region state, receipts, domain events, and outbox records.

Do not use the local `WorldControlPlane` or the gameplay PostgreSQL database as a
substitute for the consensus Control Plane.

## Ownership record

Each `world_id/ownership_unit_id` has two etcd keys:

- `.../grant` — one active grant, attached to an etcd lease.
- `.../epochs` — persistent Owner and Coordinator epoch counters; this key is
  deliberately not attached to the lease and survives expiry.

Acquisition creates a lease, reads the epoch record, then uses one etcd transaction
to compare both the epoch revision and the absence of a live grant. The same
transaction increments both epochs and writes the leased grant. A failed compare
retries; an existing grant rejects acquisition. This prevents two concurrent
servers from receiving the same ownership slot or epoch.

The grant contains separate Owner and Coordinator capability fields, epochs,
and high-entropy proofs. Only proof digests are stored in etcd and PostgreSQL.
For the current implementation, Owner and Coordinator must be the same server.
A remote Coordinator is rejected: an allowlist of server names is not proof that
the remote Coordinator participated in issuing its capability. Remote Coordinator
support remains disabled until an authenticated capability exchange is implemented.

Renewal verifies the exact grant and atomically replaces its lease using a
compare-and-swap transaction. The grant ID, identities, epochs, and proofs stay
stable while the etcd key revision advances; the old lease is revoked only after
the key has moved to the new lease. Release compares the exact grant value and
revision before deleting it and revoking its lease; a stale release cannot delete
a successor's grant.

## Runtime wiring

The adapter is injected into the existing Region runtime. Example:

```python
from app.game_runtime import (
    EtcdV3ControlPlaneClient,
    PostgresAuthoritativeCommitter,
    ServerMultiRegionRuntime,
)

control_plane = EtcdV3ControlPlaneClient(
    endpoint="https://etcd-1.internal:2379",
    server_id="server-a",
    bearer_token=ETCD_AUTH_TOKEN,
    ca_file="/etc/knowcraft/etcd-ca.pem",
    lease_ttl_seconds=15,
    request_timeout_seconds=2,
    lease_safety_margin_seconds=3,
)

runtime = ServerMultiRegionRuntime(
    world_id="world-1",
    local_server_id="server-a",
    coordinator_server_id="server-a",
    postgres_committer=PostgresAuthoritativeCommitter(),
    consensus_control_plane=control_plane,
)
```

The application must construct one etcd client per server identity from
server-scoped deployment secrets and inject it into the runtime. The client
refuses Owner identity mismatches and rejects a Coordinator identity different
from its own server identity. This is an intentional safety boundary, not a
distributed Coordinator implementation. This module does not start etcd,
provision certificates, or silently fall back when etcd is unavailable.

## Application lifespan configuration

The FastAPI lifespan creates and starts the Region runtime only when the distributed
gameplay configuration is present. If none of the required settings are present,
the existing application starts without the distributed gameplay host. A partial
configuration is a startup error; the application never silently starts a local
gameplay fallback.

Required environment:

- `KNOWCRAFT_ETCD_ENDPOINT` — etcd v3 HTTP/JSON gateway URL.
- `KNOWCRAFT_SERVER_ID` — this process's stable Owner identity.
- `KNOWCRAFT_WORLD_ID` — world hosted by this process.
- `KNOWCRAFT_GAMEPLAY_DATABASE_URL` — dedicated PostgreSQL URL using psycopg 3.

Optional environment:

- `KNOWCRAFT_COORDINATOR_SERVER_ID` — must equal `KNOWCRAFT_SERVER_ID`
  until authenticated remote Coordinator capability exchange is implemented.
- `KNOWCRAFT_ETCD_TOKEN` and `KNOWCRAFT_ETCD_CA_FILE` — etcd authentication
  token and CA bundle.
- `KNOWCRAFT_OWNERSHIP_LEASE_TTL` (15), `KNOWCRAFT_ETCD_REQUEST_TIMEOUT` (2),
  `KNOWCRAFT_OWNERSHIP_SAFETY_MARGIN` (3), and
  `KNOWCRAFT_OWNERSHIP_RENEW_INTERVAL` (5) — lease timing in seconds.
- `KNOWCRAFT_REGIONS_JSON` — initial Region definitions, required when this
  server has no persisted local Region placements.

Example Region configuration:

```json
[
  {
    "region_id": "region-0-0",
    "chunks": [[0, 0], [1, 0], [1, 1]]
  }
]
```

The application validates the JSON and registers each Region before starting the
runtime. Existing local placements are restored from the application metadata
database. Their configured Coordinator identity must match the runtime setting.
The PostgreSQL gameplay schema must already be migrated before startup; the
application lifespan does not run Alembic migrations.

On shutdown, the lifespan first stops admission and joins every Region worker.
Each Region stops its ownership-renewal worker, revokes its exact PostgreSQL fence,
and only then releases the matching etcd grant. If PostgreSQL cannot confirm that
exact fence revocation, the etcd grant is deliberately left unavailable until its
lease expires. If etcd is unavailable, the Region stays stopped and the grant
expires naturally; there is no unsafe local takeover.

## Safety and operations

- Deploy a real etcd cluster with an odd member count (normally 3 or 5) across
  independent failure domains. A single etcd process is not highly available.
- Enable TLS and etcd authentication; restrict the service account to the
  `/knowcraft/control-plane/v1/` key prefix. Do not expose the gateway publicly.
- The etcd gateway must expose the v3 KV and Lease HTTP/JSON endpoints.
- Keep server clocks synchronized. The configured lease safety margin must exceed
  the maximum expected clock skew plus network and scheduling delay. PostgreSQL
  checks the conservative lease deadline using its own wall clock.
- Keep the etcd request timeout shorter than one third of the lease TTL. The
  runtime fails closed if renewal cannot finish in time; it does not treat a
  network error as proof that ownership remains valid.
- Never delete the persistent `epochs` key during routine cleanup. Resetting it
  can reissue an old fencing epoch and invalidate the safety model.
- Ownership is not active until the matching grant has been installed in
  PostgreSQL. A successor must install its higher fencing epoch before it can
  commit. PostgreSQL remains the final write boundary.

## Current boundary

The etcd adapter implements grant acquire/renew/release and independent Owner and
Coordinator identities. Region placement, remote Worker scheduling, application
lifespan construction, monitoring/backup of the etcd cluster, and automated
reconciliation of ambiguous gameplay receipts remain separate follow-up work.
