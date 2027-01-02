# Identity PostgreSQL setup

**Current test deployment (2027-01-02):** migration `0017_identity_accounts` is applied in `Knowcraft-Gate-A-Test / test`. The restricted `knowcraft_identity_app` role and `knowcraft_identity_gateway_login` login are provisioned. The Gateway's `KNOWCRAFT_IDENTITY_DATABASE_URL` uses that login; its connection guard was verified to switch from the login principal to `knowcraft_identity_app` and reject an invalid session cookie. Production must be provisioned independently.

Identity uses the same PostgreSQL cluster/database as gameplay but a separate schema and a dedicated application role. Never reuse the gameplay runtime, fencer, event-consumer, publisher, or migration credentials.

## Before migration 0017

As a DBA, create the restricted component role and a separate login:

```sql
CREATE ROLE knowcraft_identity_app NOLOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
CREATE ROLE knowcraft_identity_login LOGIN PASSWORD '<generated-secret>'
    NOSUPERUSER NOCREATEROLE NOBYPASSRLS;
GRANT knowcraft_identity_app TO knowcraft_identity_login;
```

The login must be a member only of `knowcraft_identity_app`, must not own schema/tables, and must have no gameplay-table privileges. Migration 0017 creates schema `identity`, grants schema USAGE and table DML to the component role, and refuses to run if the role is absent or has unsafe role attributes.

## Apply migration (operator action; not run by the application)

Use the existing migration-owner URL and the existing Alembic chain:

```bash
alembic -c gameplay_alembic.ini upgrade head
```

Set `KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL` in the migration shell. Do not use the identity application login for migrations. If the database has not yet reached revision 0016, this command also applies earlier World Creation migrations; provision every prerequisite role described in [PostgreSQL runtime write-boundary setup](postgres-runtime-write-boundary-setup.md) before running it. Check the current Alembic revision first and do not treat this identity setup note as approval to apply pending gameplay migrations.

## Application configuration

Set `KNOWCRAFT_IDENTITY_DATABASE_URL` to the PostgreSQL URL for `knowcraft_identity_login`. The application executes `SET ROLE knowcraft_identity_app` at connection startup and refuses unsafe credentials or access to authoritative gameplay tables.

For local HTTP development only, set `KNOWCRAFT_IDENTITY_COOKIE_SECURE=false`; production must leave the secure-cookie default enabled and serve HTTPS.

Optional email delivery uses:

- `KNOWCRAFT_IDENTITY_SMTP_HOST`
- `KNOWCRAFT_IDENTITY_SMTP_PORT` (default 587)
- `KNOWCRAFT_IDENTITY_SMTP_USERNAME` and `KNOWCRAFT_IDENTITY_SMTP_PASSWORD` (optional for unauthenticated relay)
- `KNOWCRAFT_IDENTITY_SMTP_FROM`
- `KNOWCRAFT_IDENTITY_SMTP_SSL=true` only for implicit TLS; otherwise STARTTLS is required
- `KNOWCRAFT_IDENTITY_PUBLIC_URL` (for example the public HTTPS origin)

Without SMTP configuration, nickname/password registration and login work; optional email remains unverified and password recovery is unavailable. Never commit database or SMTP credentials.
