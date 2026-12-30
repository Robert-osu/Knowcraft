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

The grant contains independent Owner and Coordinator identities, epochs, and
high-entropy proofs. Only proof digests are stored in etcd and PostgreSQL. The
Coordinator may be a different server from the Owner; if omitted, it defaults to
the Owner server.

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
    allowed_coordinator_server_ids={"server-a"},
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
refuses accidental Owner identity mismatches; remote Coordinator identities
must be explicitly allowlisted. This configuration check complements, but does
not replace, per-server authentication and deployment-level authorization. This
module does not start etcd, provision certificates, or silently fall back when
etcd is unavailable.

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
