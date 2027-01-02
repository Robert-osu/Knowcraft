"""Add isolated nickname/password accounts, one-to-one player identity, and recovery tokens.

Revision ID: 0017_identity_accounts
Revises: 0016_world_creation_region_layers
"""
from alembic import op

revision = "0017_identity_accounts"
down_revision = "0016_world_creation_region_layers"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='knowcraft_identity_app') THEN
        RAISE EXCEPTION 'Create NOLOGIN role knowcraft_identity_app before applying identity migration';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='knowcraft_identity_app' AND
                 (rolcanlogin OR rolsuper OR rolcreaterole OR rolbypassrls)) THEN
        RAISE EXCEPTION 'knowcraft_identity_app must be a restricted NOLOGIN component role';
      END IF;
    END $$;
    CREATE SCHEMA identity AUTHORIZATION CURRENT_USER;
    REVOKE ALL ON SCHEMA identity FROM PUBLIC;
    GRANT USAGE ON SCHEMA identity TO knowcraft_identity_app;

    CREATE TABLE identity.users (
      user_id uuid PRIMARY KEY,
      nickname varchar(24) NOT NULL,
      nickname_key varchar(64) NOT NULL,
      password_hash text NOT NULL,
      email varchar(320),
      email_verified_at timestamptz,
      status varchar(24) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','disabled')),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      last_login_at timestamptz,
      CONSTRAINT ck_identity_nickname_length CHECK (char_length(nickname) BETWEEN 3 AND 24),
      CONSTRAINT ck_identity_password_hash CHECK (length(password_hash) BETWEEN 40 AND 512)
    );
    CREATE UNIQUE INDEX ux_identity_users_nickname_key ON identity.users(nickname_key);
    CREATE UNIQUE INDEX ux_identity_users_email ON identity.users(email) WHERE email IS NOT NULL;

    CREATE TABLE identity.players (
      player_id uuid PRIMARY KEY,
      user_id uuid NOT NULL UNIQUE REFERENCES identity.users(user_id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );

    CREATE TABLE identity.sessions (
      session_id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES identity.users(user_id) ON DELETE CASCADE,
      token_hash char(64) NOT NULL UNIQUE,
      csrf_token_hash char(64) NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      revoked_at timestamptz
    );
    CREATE INDEX ix_identity_sessions_user_active ON identity.sessions(user_id, expires_at)
      WHERE revoked_at IS NULL;

    CREATE TABLE identity.email_tokens (
      token_id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES identity.users(user_id) ON DELETE CASCADE,
      email varchar(320) NOT NULL,
      purpose varchar(24) NOT NULL CHECK (purpose IN ('verify_email','password_reset')),
      token_hash char(64) NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      consumed_at timestamptz
    );
    CREATE INDEX ix_identity_email_tokens_user ON identity.email_tokens(user_id, purpose, expires_at)
      WHERE consumed_at IS NULL;

    CREATE TABLE identity.rate_limits (
      scope varchar(48) NOT NULL,
      key_hash char(64) NOT NULL,
      window_started_at timestamptz NOT NULL,
      attempt_count integer NOT NULL CHECK (attempt_count >= 1),
      PRIMARY KEY (scope, key_hash)
    );

    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA identity TO knowcraft_identity_app;
    REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA identity FROM knowcraft_identity_app;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON ALL TABLES IN SCHEMA identity FROM knowcraft_identity_app;
    REVOKE ALL ON SCHEMA identity FROM knowcraft_identity_app;
    DROP SCHEMA identity CASCADE;
    """)
