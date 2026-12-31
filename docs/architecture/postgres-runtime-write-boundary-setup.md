# PostgreSQL gameplay write-boundary setup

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

Do not grant either login superuser, CREATEROLE, table ownership, membership in
another role, or direct DML/TRIGGER privileges on authoritative gameplay tables.
Do not grant the runtime login membership in the fencer role.

## Migration identity

Run Alembic with `KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL` using the non-superuser
owner of all authoritative gameplay tables; that migration identity also needs
`CREATE` on the `public` schema. Runtime and fencer logins must not have `CREATE`
there. Runtime uses
`KNOWCRAFT_GAMEPLAY_DATABASE_URL`; fence lifecycle uses
`KNOWCRAFT_GAMEPLAY_FENCER_DATABASE_URL`. Never reuse the migration URL for either
application connection.
