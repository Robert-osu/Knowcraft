#!/usr/bin/env bash
# Read-only preflight for the Knowcraft PostgreSQL gameplay deployment.
# Does not install packages, create roles/extensions, alter grants, or run migrations.
set -uo pipefail

section() { printf '\n== %s ==\n' "$1"; }
ok()      { printf '[OK]   %s\n' "$1"; }
warn()    { printf '[WARN] %s\n' "$1"; }
fail()    { printf '[FAIL] %s\n' "$1"; }

section "Operating system"
if [[ -r /etc/os-release ]]; then
  . /etc/os-release
  printf 'OS: %s (%s)\n' "${PRETTY_NAME:-unknown}" "${ID:-unknown}"
else
  warn "/etc/os-release is unavailable"
fi

section "PostgreSQL client and development tools"
if command -v psql >/dev/null 2>&1; then
  psql --version
  ok "psql is installed"
else
  fail "psql is not installed or not on PATH"
fi

if command -v pg_config >/dev/null 2>&1; then
  printf 'pg_config: %s\n' "$(pg_config --version)"
  printf 'pkglibdir: %s\n' "$(pg_config --pkglibdir)"
  printf 'sharedir:  %s\n' "$(pg_config --sharedir)"
  ok "PostgreSQL development tools are available"
else
  warn "pg_config is unavailable; server package/version matching cannot be checked locally"
fi

section "Package manager and PostgreSQL extension package availability"
if command -v apt-cache >/dev/null 2>&1; then
  apt-cache policy postgresql-$(pg_config --version 2>/dev/null | grep -oE '[0-9]+' | head -1)-pgsodium 2>/dev/null || true
  apt-cache search '^postgresql-[0-9]+-pgsodium >/dev/null 2>&1; then
  dnf --cacheonly list available '*pgsodium*' 2>/dev/null || warn "DNF cache has no pgsodium package metadata"
elif command -v zypper >/dev/null 2>&1; then
  zypper --non-interactive search -s pgsodium 2>/dev/null || true
else
  warn "No supported package manager detected (apt, dnf, zypper)"
fi

section "Database connection"
DB_URL="${KNOWCRAFT_GAMEPLAY_PREFLIGHT_DATABASE_URL:-${KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL:-}}"
if [[ -z "$DB_URL" ]]; then
  warn "Set KNOWCRAFT_GAMEPLAY_PREFLIGHT_DATABASE_URL to a DBA/preflight connection URL to inspect the target database"
  warn "No connection was attempted; no credentials are required as script arguments"
  exit 0
fi
if ! command -v psql >/dev/null 2>&1; then
  fail "Cannot inspect database without psql"
  exit 2
fi

if ! psql "$DB_URL" -X -v ON_ERROR_STOP=1 -Atqc 'SELECT 1' >/dev/null 2>&1; then
  fail "Could not connect to the target database (connection details are intentionally not printed)"
  exit 2
fi
ok "Connected to target database"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c \
  "SELECT 'database/user', current_database() || ' / ' || current_user,
          'server', current_setting('server_version'),
          'server_num', current_setting('server_version_num');"

section "Required cryptographic extensions"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c "
  SELECT name, default_version, installed_version
    FROM pg_available_extensions
   WHERE name IN ('pgcrypto', 'pgsodium')
   ORDER BY name;
  SELECT 'pgcrypto_installed', extversion FROM pg_extension WHERE extname = 'pgcrypto';
  SELECT 'pgcrypto_sha256_digest',
         to_regprocedure('digest(bytea,text)') IS NOT NULL;
  SELECT 'pgsodium_installed', extversion FROM pg_extension WHERE extname = 'pgsodium';
  SELECT 'pgsodium_ed25519_verify',
         to_regprocedure('pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)') IS NOT NULL;
"

section "Required component roles"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c "
  SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolbypassrls
    FROM pg_roles
   WHERE rolname IN ('knowcraft_gameplay_runtime', 'knowcraft_gameplay_fencer',
                     'knowcraft_gameplay_runtime_login', 'knowcraft_gameplay_fencer_login',
                     'knowcraft_gameplay_event_consumer', 'knowcraft_gameplay_event_consumer_login')
   ORDER BY rolname;
"

section "Trusted schema and migration principal"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c "
  SELECT 'public_create_by_current_user',
         has_schema_privilege(current_user, 'public', 'CREATE');
  SELECT 'current_user_is_superuser',
         COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), true);
  SELECT 'pgcrypto_digest_execute',
         CASE WHEN to_regprocedure('digest(bytea,text)') IS NULL
              THEN false
              ELSE has_function_privilege(current_user, 'digest(bytea,text)', 'EXECUTE')
          END;
  SELECT 'pgsodium_verify_execute',
         CASE WHEN to_regprocedure('pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)') IS NULL
              THEN false
              ELSE has_function_privilege(current_user,
                   'pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)', 'EXECUTE')
          END;
"

section "Migration state"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -Atqc "
  SELECT to_regclass('public.alembic_version') IS NOT NULL;
" | while read -r present; do
  if [[ "$present" == "t" ]]; then
    psql "$DB_URL" -X -v ON_ERROR_STOP=1 -Atc 'SELECT version_num FROM public.alembic_version ORDER BY version_num;'
  else
    warn "alembic_version table is not present"
  fi
done

section "Safety"
ok "This script is read-only. It does not install packages, alter the database, or run migrations."
printf '\nNext: review the report, then perform package installation, DBA role setup, extension creation, and Alembic migrations as separate explicit steps.\n'
 2>/dev/null || true
  apt-cache policy postgresql-contrib 2>/dev/null || true
elif command -v dnf >/dev/null 2>&1; then
  dnf --cacheonly list available '*pgsodium*' 2>/dev/null || warn "DNF cache has no pgsodium package metadata"
elif command -v zypper >/dev/null 2>&1; then
  zypper --non-interactive search -s pgsodium 2>/dev/null || true
else
  warn "No supported package manager detected (apt, dnf, zypper)"
fi

section "Database connection"
DB_URL="${KNOWCRAFT_GAMEPLAY_PREFLIGHT_DATABASE_URL:-${KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL:-}}"
if [[ -z "$DB_URL" ]]; then
  warn "Set KNOWCRAFT_GAMEPLAY_PREFLIGHT_DATABASE_URL to a DBA/preflight connection URL to inspect the target database"
  warn "No connection was attempted; no credentials are required as script arguments"
  exit 0
fi
if ! command -v psql >/dev/null 2>&1; then
  fail "Cannot inspect database without psql"
  exit 2
fi

if ! psql "$DB_URL" -X -v ON_ERROR_STOP=1 -Atqc 'SELECT 1' >/dev/null 2>&1; then
  fail "Could not connect to the target database (connection details are intentionally not printed)"
  exit 2
fi
ok "Connected to target database"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c \
  "SELECT 'database/user', current_database() || ' / ' || current_user,
          'server', current_setting('server_version'),
          'server_num', current_setting('server_version_num');"

section "Required cryptographic extensions"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c "
  SELECT name, default_version, installed_version
    FROM pg_available_extensions
   WHERE name IN ('pgcrypto', 'pgsodium')
   ORDER BY name;
  SELECT 'pgcrypto_installed', extversion FROM pg_extension WHERE extname = 'pgcrypto';
  SELECT 'pgcrypto_sha256_digest',
         to_regprocedure('digest(bytea,text)') IS NOT NULL;
  SELECT 'pgsodium_installed', extversion FROM pg_extension WHERE extname = 'pgsodium';
  SELECT 'pgsodium_ed25519_verify',
         to_regprocedure('pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)') IS NOT NULL;
"

section "Required component roles"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c "
  SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolbypassrls
    FROM pg_roles
   WHERE rolname IN ('knowcraft_gameplay_runtime', 'knowcraft_gameplay_fencer',
                     'knowcraft_gameplay_runtime_login', 'knowcraft_gameplay_fencer_login',
                     'knowcraft_gameplay_event_consumer', 'knowcraft_gameplay_event_consumer_login')
   ORDER BY rolname;
"

section "Trusted schema and migration principal"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -AtF ' | ' -c "
  SELECT 'public_create_by_current_user',
         has_schema_privilege(current_user, 'public', 'CREATE');
  SELECT 'current_user_is_superuser',
         COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), true);
  SELECT 'pgcrypto_digest_execute',
         CASE WHEN to_regprocedure('digest(bytea,text)') IS NULL
              THEN false
              ELSE has_function_privilege(current_user, 'digest(bytea,text)', 'EXECUTE')
          END;
  SELECT 'pgsodium_verify_execute',
         CASE WHEN to_regprocedure('pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)') IS NULL
              THEN false
              ELSE has_function_privilege(current_user,
                   'pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)', 'EXECUTE')
          END;
"

section "Migration state"
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -Atqc "
  SELECT to_regclass('public.alembic_version') IS NOT NULL;
" | while read -r present; do
  if [[ "$present" == "t" ]]; then
    psql "$DB_URL" -X -v ON_ERROR_STOP=1 -Atc 'SELECT version_num FROM public.alembic_version ORDER BY version_num;'
  else
    warn "alembic_version table is not present"
  fi
done

section "Safety"
ok "This script is read-only. It does not install packages, alter the database, or run migrations."
printf '\nNext: review the report, then perform package installation, DBA role setup, extension creation, and Alembic migrations as separate explicit steps.\n'
