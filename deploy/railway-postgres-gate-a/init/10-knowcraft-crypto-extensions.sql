-- Knowcraft Gate A candidate image: install extensions only during first init
-- of a NEW PostgreSQL data directory. No gameplay migrations or roles are run here.
\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pgsodium;
