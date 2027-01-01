# Railway PostgreSQL image for Knowcraft Gate A

This directory builds an **isolated candidate PostgreSQL image** for checking the
Gate A cryptographic prerequisites on Railway. It does not replace the current
database, run Alembic migrations, create Knowcraft roles, or provision Coordinator
keys.

## Image design

- Base: Railway's SSL-enabled PostgreSQL image, preserving its TLS and
  Railway-aware volume/entrypoint behavior.
- **pgcrypto**: installed from the PostgreSQL contrib packages matching the base
  image's PostgreSQL major version.
- **pgsodium**: installed as the signed PIGSTY Debian package matching that same
  PostgreSQL major version; its runtime dependency on libsodium is package-managed.
- The build checks that both extension control files exist, prints the shared-library
  dependencies of pgsodium.so, and fails only when a dependency is unresolved.
  It does not assume that the library must expose a dynamically linked entry named
  `libsodium`; package installation supplies package-managed dependencies.
- On a fresh data directory only, the init SQL creates pgcrypto and pgsodium.
  It does not run on an already initialized volume.

PIGSTY documents Debian 12/13 packages for PostgreSQL 15–19 and x86_64/aarch64.
The image deliberately fails the build on an unsupported Debian codename instead
of silently installing from an unverified repository.

## Build on Railway as a separate test service

1. Create a **new PostgreSQL test service** in the Railway project. Do not modify,
   stop, or detach the existing PostgreSQL service.
2. Connect this repository to that new service using branch
   **feature/railway-postgres-pgsodium**.
3. Set the service Root Directory to
   **/deploy/railway-postgres-gate-a** so Railway uses this Dockerfile and its
   adjacent init directory as the build context.
4. Keep the default build argument
   **POSTGRES_BASE_IMAGE=ghcr.io/railwayapp-templates/postgres-ssl:18** for the
   isolated PostgreSQL 18 test service. If changing the base image, choose a
   Railway SSL image with the **same PostgreSQL major version** as the intended
   test database.
5. Attach a **new empty Railway Volume**. For PostgreSQL 18+, mount it at
   **/var/lib/postgresql/data**. This is the expected mount path for the
   selected Railway SSL-enabled PostgreSQL image (including the PostgreSQL 18
   candidate used here). Do not infer the mount path from the PostgreSQL major
   version alone; follow the selected image's entrypoint contract.
6. Configure the test database's **POSTGRES_DB**, **POSTGRES_USER**, and
   **POSTGRES_PASSWORD** using Railway service variables. Do not copy production
   credentials into this test service.
7. Deploy the test service. The image build and database initialization affect
   only this new service and its new volume.

Do not connect the application runtime to this test database. Do not point this
image at the existing database volume as an experiment.

## Read-only verification after the test service starts

Connect to the test service with Railway's read-only connection or a read-only
database login and run:

~~~sql
SELECT version(), current_database(), current_user;

SELECT extname, extversion
FROM pg_extension
WHERE extname IN ('pgcrypto', 'pgsodium')
ORDER BY extname;

SELECT
    to_regprocedure('digest(bytea,text)') AS pgcrypto_sha256_digest,
    to_regprocedure(
        'pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)'
    ) AS pgsodium_ed25519_verify;

SELECT
    has_function_privilege(current_user, 'digest(bytea,text)', 'EXECUTE')
        AS can_execute_sha256,
    has_function_privilege(
        current_user,
        'pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)',
        'EXECUTE'
    ) AS can_execute_ed25519_verify;
~~~

Expected: both extensions appear in pg_extension, both function lookups are
non-NULL, and the verification role has the required EXECUTE privileges. This is
an environment smoke check, not proof that the Gate A permission boundary passes.

## Existing database warning

The init SQL is executed only when PostgreSQL initializes an empty data directory.
On an existing database, installing the image does **not** create the extensions;
that would require a separate, explicitly approved DBA SQL operation.

Before any eventual image replacement, first establish the existing server's
PostgreSQL major version and Railway volume mount path. A PostgreSQL major-version
mismatch must stop the deployment; changing the image tag is not a database
upgrade. Preserve a backup/restore path and validate the candidate on a separate
volume before planning any cutover.

## Scope boundary

This image supplies extension binaries and creates the two crypto extensions on
its own fresh test database. It does not execute migrations 0009–0014, create
runtime/fencer/operator roles, change grants, register public keys, or run
negative credential tests. Those remain separate Gate A steps requiring explicit
approval.
