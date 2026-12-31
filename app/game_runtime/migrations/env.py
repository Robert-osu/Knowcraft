from __future__ import annotations

import os
from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool
from sqlalchemy.engine import make_url

from app.game_runtime.gameplay_models import GameplayBase

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

raw_url = os.getenv("KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL", "").strip()
if not raw_url:
    raise RuntimeError(
        "KNOWCRAFT_GAMEPLAY_MIGRATION_DATABASE_URL must use a PostgreSQL migration/owner account; "
        "the runtime URL is intentionally not accepted for schema changes"
    )
url = make_url(raw_url)
if url.drivername == "postgresql":
    url = url.set(drivername="postgresql+psycopg")
if url.drivername != "postgresql+psycopg":
    raise RuntimeError("Gameplay migrations require PostgreSQL with psycopg 3")
config.set_main_option("sqlalchemy.url", url.render_as_string(hide_password=False).replace("%", "%%"))

target_metadata = GameplayBase.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    try:
        with connectable.connect() as connection:
            context.configure(
                connection=connection,
                target_metadata=target_metadata,
                compare_type=True,
            )
            with context.begin_transaction():
                context.run_migrations()
    finally:
        connectable.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
