# PostgreSQL gameplay write boundary

The authoritative gameplay schema is writable only through the SECURITY DEFINER
procedures introduced by migration `0010_authoritative_write_boundary`.

## Connection identities

Use three separate PostgreSQL login identities:

| Environment variable | Login purpose | Required role |
| --- | --- | --- |
| `KNOWCRAFT_GAMEPLAY_DATABASE_URL` | ordinary runtime, receipt lifecycle, authoritative command commits, outbox relay | `knowcraft_gameplay_runtime` |
| `KNOWCRAFT_GAMEPLAY_FENCER_DATABASE_URL` | trusted Control Plane grant installation and revocation | `knowcraft_gameplay_fencer` |
| `KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL` | Alembic schema changes only | owner of the gameplay tables |

The application explicitly executes `SET ROLE` to the corresponding NOLOGIN role
when each connection is opened. Startup checks reject superusers, CREATEROLE/BYPASSRLS logins, logins with direct
authoritative DML grants, and logins that own or inherit ownership of the protected
tables. Each login must be a member of only its designated component role. Do not
give the ordinary runtime login membership in the fencer role or any other role.

## Provisioning

Before migration 0010, a DBA creates the two NOLOGIN group roles. This keeps
CREATEROLE out of the migration account:

```sql
CREATE ROLE knowcraft_gameplay_runtime NOLOGIN;
CREATE ROLE knowcraft_gameplay_fencer NOLOGIN;
```

After migration 0010, create the component logins and grant each one only its role:

```sql
CREATE ROLE knowcraft_gameplay_runtime_login LOGIN PASSWORD '...';
CREATE ROLE knowcraft_gameplay_fencer_login LOGIN PASSWORD '...';

GRANT knowcraft_gameplay_runtime TO knowcraft_gameplay_runtime_login;
GRANT knowcraft_gameplay_fencer TO knowcraft_gameplay_fencer_login;
```

Supply those logins in the two runtime URLs. Keep the migration URL separate and
available only to deployment/migration operations. Prefer a secret manager over
literal passwords in shell history or committed configuration.

The migration must run as the non-superuser owner of all authoritative gameplay
tables. The NOLOGIN roles must already exist before Alembic runs.

## Permission boundary

- Runtime and fencer roles have SELECT on the authoritative tables.
- Neither role has direct INSERT, UPDATE, DELETE, or TRUNCATE privileges.
- Runtime can execute receipt lifecycle, authoritative commit, and outbox procedures.
- Only the fencer role can execute Owner fence install/revoke procedures.
- The procedure owner is the gameplay table owner; procedures pin their search path
  to `pg_catalog, public, pg_temp` (with the temporary schema last) and do not accept caller-controlled SQL identifiers.
- PostgreSQL checks Owner/Coordinator proof digests, installed epochs, grant
  metadata, lease expiry, receipt identity, and Region state version inside the
  transaction.

The fencer credential is a separate trust boundary. It must be held only by the
trusted Control Plane/Region lifecycle component, never by a Gateway or client-facing
process.

This permission model does not make a compromised trusted Owner or fencer process
harmless: those components legitimately possess capabilities to commit or install
ownership. Remote Ed25519 Coordinator attestations are verified by pgsodium inside
PostgreSQL against a restricted public-key registry. The one-server self-Coordinator
mode remains unsigned.



## Ready-made PostgreSQL components and responsibility split

Gate A deliberately reuses PostgreSQL and established cryptographic extensions; the
application-specific SQL is limited to composing Knowcraft's Owner/Coordinator,
receipt, state-version, event, and outbox invariants into one atomic commit boundary.
It is not a replacement implementation of PostgreSQL transactions, row locks, ACLs,
or cryptographic algorithms.

- PostgreSQL supplies transactions, row-level locking, roles, grants, and
  `SECURITY DEFINER` execution. The procedures serialize fence installation and
  authoritative commits on the same ownership-fence row.
- `pgcrypto.digest(..., 'sha256')` hashes high-entropy Owner and Coordinator proof
  values inside PostgreSQL. The corresponding raw proofs are never stored in the
  fence table. This is separate from public-key signature verification; the digest
  and signature checks solve different problems.
- `pgsodium.crypto_sign_verify_detached` supplies the ready-made libsodium Ed25519
  verification primitive for remote Coordinator attestations. Python's
  `cryptography` implementation signs attestations at the Coordinator and offers
  optional local preflight verification; PostgreSQL's pgsodium check is authoritative
  at fence installation, revocation, and commit.

The pgsodium use here needs its extension package and `CREATE EXTENSION pgsodium`,
but does not use pgsodium Server Key Management, transparent column encryption, or a
server-managed root key: verification uses a public key pinned in
`gameplay_coordinator_signing_keys`. Do not add a custom Ed25519 implementation.

No reviewed drop-in extension replaces the complete Gate A contract. In particular,
a generic lease/fencing extension would not by itself bind a Coordinator's signed
grant to the exact Owner, Region, lease, receipt, and atomic state/event/outbox
transaction. Keep the small Knowcraft-specific procedures for that composition and
use PostgreSQL's built-in concurrency and privilege mechanisms underneath them.

## Coordinator Ed25519 verification

Migration `0011_coordinator_ed25519_db` uses the PostgreSQL `pgsodium`
extension's `crypto_sign_verify_detached` (libsodium Ed25519) function. Trusted
public keys are pinned in `gameplay_coordinator_signing_keys`, keyed by
Coordinator ID and immutable key ID. The SECURITY DEFINER wrappers validate the
signed canonical payload against the exact world, ownership unit, Owner identity
and epoch, Coordinator identity and epoch, grant ID, Control Plane revision, and
lease expiry passed to the operation, then verify the detached signature using
the pinned public key. Missing, revoked, malformed, mismatched, or invalid
attestations fail closed. Runtime/fencer roles cannot read or modify the key
registry and cannot call the unverified underlying procedures.

The one-server self-Coordinator case (Coordinator ID equals Owner ID) remains a
local trusted mode and does not require a detached signature. It is not a
cross-server authorization path. This source implementation does not prove that
the deployed database has pgsodium installed, that public keys are provisioned,
or that the effective deployed grants match the intended role boundary.
