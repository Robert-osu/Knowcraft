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
when each connection is opened. Startup checks reject superusers, logins with direct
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
  to `pg_catalog, public` and do not accept caller-controlled SQL identifiers.
- PostgreSQL checks Owner/Coordinator proof digests, installed epochs, grant
  metadata, lease expiry, receipt identity, and Region state version inside the
  transaction.

The fencer credential is a separate trust boundary. It must be held only by the
trusted Control Plane/Region lifecycle component, never by a Gateway or client-facing
process.

This permission model does not make a compromised trusted Owner or fencer process
harmless: those components legitimately possess capabilities to commit or install
ownership. Ed25519 Coordinator attestation verification remains in the trusted
application layer; PostgreSQL validates the installed Coordinator proof and grant.
