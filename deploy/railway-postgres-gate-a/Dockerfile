# Knowcraft Gate A candidate image for an ISOLATED Railway PostgreSQL service.
# Do not point this image at an existing volume until the PostgreSQL major version
# and volume layout have been confirmed to match exactly.
ARG POSTGRES_BASE_IMAGE=ghcr.io/railwayapp-templates/postgres-ssl:18
FROM $POSTGRES_BASE_IMAGE

# Keep Railway's SSL/volume-aware entrypoint and add only the missing extensions.
# PIGSTY publishes signed Debian packages for pgsodium across supported PostgreSQL
# majors. The package is selected from the running base image's PG_MAJOR so the
# extension binary is built for the exact server major.
RUN set -eux; \
    . /etc/os-release; \
    CODENAME="$VERSION_CODENAME"; \
    case "$CODENAME" in bookworm|trixie) ;; *) echo "Unsupported Debian release: $CODENAME" >&2; exit 1 ;; esac; \
    PG_MAJOR="$(pg_config --version | sed -E 's/^PostgreSQL ([0-9]+).*/\1/')"; \
    test -n "$PG_MAJOR"; \
    apt-mark hold "postgresql-$PG_MAJOR" "postgresql-client-$PG_MAJOR"; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg; \
    install -d -m 0755 /etc/apt/keyrings; \
    curl -fsSL https://repo.pigsty.io/key -o /tmp/pigsty.asc; \
    gpg --batch --dearmor -o /etc/apt/keyrings/pigsty.gpg /tmp/pigsty.asc; \
    chmod 0644 /etc/apt/keyrings/pigsty.gpg; \
    echo "deb [signed-by=/etc/apt/keyrings/pigsty.gpg] https://repo.pigsty.io/apt/pgsql/$CODENAME $CODENAME main" > /etc/apt/sources.list.d/pigsty-pgsql.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        "postgresql-contrib-$PG_MAJOR" \
        "postgresql-$PG_MAJOR-pgsodium"; \
    apt-mark unhold "postgresql-$PG_MAJOR" "postgresql-client-$PG_MAJOR"; \
    EXTENSION_DIR="$(pg_config --sharedir)/extension"; \
    PKGLIB_DIR="$(pg_config --pkglibdir)"; \
    test -f "$EXTENSION_DIR/pgcrypto.control"; \
    test -f "$EXTENSION_DIR/pgsodium.control"; \
    test -f "$PKGLIB_DIR/pgsodium.so"; \
    ldd "$PKGLIB_DIR/pgsodium.so" > /tmp/pgsodium-ldd.txt; \
    cat /tmp/pgsodium-ldd.txt; \
    if grep -q 'not found' /tmp/pgsodium-ldd.txt; then \
        echo "pgsodium.so has unresolved shared-library dependencies" >&2; \
        exit 1; \
    fi; \
    rm -f /tmp/pgsodium-ldd.txt; \
    rm -f /tmp/pigsty.asc; \
    rm -rf /var/lib/apt/lists/*

# These scripts run only when PostgreSQL initializes a NEW, empty data directory.
# They do not run against an already initialized Railway volume.
COPY --chmod=644 ./init/10-knowcraft-crypto-extensions.sql /docker-entrypoint-initdb.d/10-knowcraft-crypto-extensions.sql
