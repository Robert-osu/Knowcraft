#!/usr/bin/env bash
# Independent, read-only Gate A verification for the PostgreSQL gameplay boundary.
# Requires a DBA/read-only audit connection able to inspect catalog metadata.
set -euo pipefail

DB_URL="${KNOWCRAFT_GAMEPLAY_GATE_A_DATABASE_URL:-}"
if [[ -z "$DB_URL" ]]; then
  printf '[FAIL] Set KNOWCRAFT_GAMEPLAY_GATE_A_DATABASE_URL to the target database URL.\n' >&2
  exit 2
fi
if ! command -v psql >/dev/null 2>&1; then
  printf '[FAIL] psql is not installed or not on PATH.\n' >&2
  exit 2
fi

SQL=$(cat <<'SQL'
WITH
required_tables(name) AS (
    VALUES
      ('gameplay_ownership_fences'),
      ('gameplay_region_states'),
      ('gameplay_command_receipts'),
      ('gameplay_domain_events'),
      ('gameplay_outbox'),
      ('gameplay_ownership_transitions'),
      ('gameplay_command_reconciliations')
),
component_roles(name) AS (
    VALUES ('knowcraft_gameplay_runtime'), ('knowcraft_gameplay_fencer')
),
login_roles(login_name, component_name) AS (
    VALUES
      ('knowcraft_gameplay_runtime_login', 'knowcraft_gameplay_runtime'),
      ('knowcraft_gameplay_fencer_login', 'knowcraft_gameplay_fencer')
),
principal_roles(name) AS (
    SELECT name FROM component_roles
    UNION ALL
    SELECT login_name FROM login_roles
),
required_functions(name, signature, allowed_role) AS (
    VALUES
      ('install_fence_verified',
       'public.gameplay_install_fence_verified(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb,text,bytea,bytea)',
       'knowcraft_gameplay_fencer'),
      ('revoke_fence_verified',
       'public.gameplay_revoke_fence_verified(text,text,text,bigint,text,text,bigint,text,text,bigint,timestamptz,text,bytea,bytea)',
       'knowcraft_gameplay_fencer'),
      ('authoritative_commit_verified',
       'public.gameplay_authoritative_commit_verified(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb,timestamptz,text,bytea,bytea)',
       'knowcraft_gameplay_runtime'),
      ('receipt_claim',
       'public.gameplay_receipt_claim(jsonb)',
       'knowcraft_gameplay_runtime'),
      ('receipt_transition',
       'public.gameplay_receipt_transition(text,text,text,text,text,text,jsonb,text)',
       'knowcraft_gameplay_runtime'),
      ('outbox_claim',
       'public.gameplay_outbox_claim(integer,integer)',
       'knowcraft_gameplay_runtime'),
      ('outbox_ack',
       'public.gameplay_outbox_ack(text,text)',
       'knowcraft_gameplay_runtime'),
      ('outbox_retry',
       'public.gameplay_outbox_retry(text,text,integer,text)',
       'knowcraft_gameplay_runtime')
),
checks AS (
    SELECT
      CASE WHEN EXISTS (SELECT 1 FROM pg_extension WHERE extname='pgsodium')
             AND to_regprocedure('pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)') IS NOT NULL
           THEN 'PASS' ELSE 'FAIL' END AS status,
      'pgsodium' AS check_name,
      'extension and detached Ed25519 verifier are installed' AS detail

    UNION ALL
    SELECT
      CASE
        WHEN to_regclass('public.alembic_version') IS NULL THEN 'FAIL'
        WHEN array_to_string(
               xpath('/table/row/version_num/text()',
                     query_to_xml('SELECT version_num FROM public.alembic_version ORDER BY version_num',
                                  false, true, '')),
               ','
             ) = '0014_headquarters_assignment_reports' THEN 'PASS'
        ELSE 'FAIL' END,
      'migration_head',
      'Alembic head is exactly 0014_headquarters_assignment_reports'

    UNION ALL
    SELECT
      CASE WHEN count(*)=2
             AND bool_and(NOT rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolbypassrls)
           THEN 'PASS' ELSE 'FAIL' END,
      'component_roles',
      'runtime and fencer roles exist as NOLOGIN, non-superuser, non-CREATEROLE, non-BYPASSRLS roles'
    FROM pg_roles
    WHERE rolname IN (SELECT name FROM component_roles)

    UNION ALL
    SELECT
      CASE WHEN count(*)=2
             AND bool_and(rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolbypassrls)
           THEN 'PASS' ELSE 'FAIL' END,
      'login_roles',
      'separate runtime/fencer login roles exist with restricted role attributes'
    FROM pg_roles
    WHERE rolname IN (SELECT login_name FROM login_roles)

    UNION ALL
    SELECT
      CASE WHEN NOT EXISTS (
        SELECT 1
          FROM login_roles l
          LEFT JOIN pg_roles login ON login.rolname=l.login_name
          LEFT JOIN pg_roles component ON component.rolname=l.component_name
         WHERE login.oid IS NULL OR component.oid IS NULL
            OR NOT pg_has_role(login.oid, component.oid, 'MEMBER')
            OR (SELECT count(*)
                  FROM pg_auth_members m
                 WHERE m.member=login.oid) <> 1
            OR EXISTS (
                SELECT 1 FROM pg_auth_members m
                 WHERE m.member=login.oid AND m.roleid<>component.oid
            )
      ) THEN 'PASS' ELSE 'FAIL' END,
      'login_membership',
      'each login inherits exactly its own component role and no other direct role'
    
    UNION ALL
    SELECT
      CASE WHEN (SELECT count(*) FROM pg_roles
                         WHERE rolname IN (SELECT name FROM principal_roles))=4
             AND NOT EXISTS (
               SELECT 1 FROM pg_roles r
                WHERE r.rolname IN (SELECT name FROM principal_roles)
                  AND has_schema_privilege(r.oid,'public','CREATE')
             )
           THEN 'PASS' ELSE 'FAIL' END,
      'trusted_schema',
      'neither component role nor login can CREATE in public'

    UNION ALL
    SELECT
      CASE WHEN NOT EXISTS (
        SELECT 1
          FROM pg_namespace n,
               LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
         WHERE n.nspname='public'
           AND a.grantee=0
           AND a.privilege_type='CREATE'
      ) THEN 'PASS' ELSE 'FAIL' END,
      'public_schema_public_create',
      'PUBLIC has no CREATE privilege on the SECURITY DEFINER trusted schema'

    UNION ALL
    SELECT
      CASE WHEN
        (SELECT count(*) FROM required_tables t
          WHERE to_regclass('public.'||t.name) IS NOT NULL)=7
        AND NOT EXISTS (
          SELECT 1 FROM principal_roles r
           JOIN pg_roles pr ON pr.rolname=r.name
           CROSS JOIN required_tables t
           JOIN pg_class c ON c.oid=to_regclass('public.'||t.name)
          WHERE has_table_privilege(pr.oid, c.oid, 'INSERT')
             OR has_table_privilege(pr.oid, c.oid, 'UPDATE')
             OR has_table_privilege(pr.oid, c.oid, 'DELETE')
             OR has_table_privilege(pr.oid, c.oid, 'TRUNCATE')
             OR has_table_privilege(pr.oid, c.oid, 'TRIGGER')
        ) THEN 'PASS' ELSE 'FAIL' END,
      'table_write_privileges',
      'component roles have no direct/effective DML, TRUNCATE, or TRIGGER on authoritative tables'

    UNION ALL
    SELECT
      CASE WHEN
        (SELECT count(*) FROM required_tables t
          WHERE to_regclass('public.'||t.name) IS NOT NULL)=7
        AND NOT EXISTS (
          SELECT 1 FROM principal_roles r
          JOIN pg_roles pr ON pr.rolname=r.name
          CROSS JOIN required_tables t
          JOIN pg_class c ON c.oid=to_regclass('public.'||t.name)
           WHERE pg_has_role(pr.oid, c.relowner, 'MEMBER')
        ) THEN 'PASS' ELSE 'FAIL' END,
      'table_ownership',
      'component roles are not members of authoritative table owners'

    UNION ALL
    SELECT
      CASE WHEN count(*)=8
             AND bool_and(p.prosecdef)
             AND bool_and(p.proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp'])
           THEN 'PASS' ELSE 'FAIL' END,
      'security_definer_functions',
      'all verified and receipt/outbox entry points exist as SECURITY DEFINER with pinned search_path'
    FROM required_functions f
    JOIN pg_proc p ON p.oid=to_regprocedure(f.signature)

    UNION ALL
    SELECT
      CASE WHEN count(*)=9
             AND bool_and(p.prosecdef)
             AND bool_and(p.proconfig @> ARRAY['search_path=pg_catalog, public, pg_temp'])
             AND bool_and(p.proowner = table_owner.relowner)
             AND bool_and(NOT owner.rolsuper AND NOT owner.rolcreaterole AND NOT owner.rolbypassrls)
           THEN 'PASS' ELSE 'FAIL' END,
      'security_definer_owner',
      'all nine trusted procedures share the non-superuser, non-CREATEROLE, non-BYPASSRLS authoritative table owner'
    FROM (
      SELECT to_regprocedure(f.signature) AS oid FROM required_functions f
      UNION ALL
      SELECT to_regprocedure(
        'public.gameplay_verify_coordinator_attestation(text,text,text,bigint,text,bigint,text,bigint,timestamptz,text,bytea,bytea)'
      )
    ) targets
    JOIN pg_proc p ON p.oid=targets.oid
    JOIN pg_roles owner ON owner.oid=p.proowner
    CROSS JOIN (
      SELECT relowner FROM pg_class
       WHERE oid=to_regclass('public.gameplay_ownership_fences')
    ) table_owner

    UNION ALL
    SELECT
      CASE WHEN NOT EXISTS (
        SELECT 1
          FROM required_functions f
          JOIN pg_proc p ON p.oid=to_regprocedure(f.signature)
          JOIN pg_roles allowed ON allowed.rolname=f.allowed_role
          JOIN pg_roles other_role ON other_role.rolname=
                 CASE WHEN f.allowed_role='knowcraft_gameplay_runtime'
                      THEN 'knowcraft_gameplay_fencer'
                      ELSE 'knowcraft_gameplay_runtime' END
         WHERE NOT has_function_privilege(allowed.oid, p.oid, 'EXECUTE')
            OR has_function_privilege(other_role.oid, p.oid, 'EXECUTE')
            OR EXISTS (
                 SELECT 1
                   FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                  WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
            )
      ) THEN 'PASS' ELSE 'FAIL' END,
      'verified_function_acl',
      'only the intended component role can execute each verified/runtime procedure; PUBLIC cannot'

    UNION ALL
    SELECT
      CASE WHEN
        (SELECT count(*)
           FROM (VALUES
             ('public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb)'),
             ('public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint)'),
             ('public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb)'),
             ('public.gameplay_verify_coordinator_attestation(text,text,text,bigint,text,bigint,text,bigint,timestamptz,text,bytea,bytea)')
           ) AS expected(signature)
          WHERE to_regprocedure(expected.signature) IS NOT NULL)=4
        AND NOT EXISTS (
        SELECT 1
          FROM (VALUES
            ('public.gameplay_install_fence(text,text,text,bigint,text,text,bigint,text,bigint,text,text,bigint,timestamptz,jsonb)'),
            ('public.gameplay_revoke_fence(text,text,text,bigint,text,text,bigint,text,text,bigint)'),
            ('public.gameplay_authoritative_commit(text,text,text,text,text,text,integer,text,text,text,bigint,text,text,bigint,text,text,bigint,bigint,jsonb,jsonb,jsonb)'),
            ('public.gameplay_verify_coordinator_attestation(text,text,text,bigint,text,bigint,text,bigint,timestamptz,text,bytea,bytea)')
          ) AS legacy(signature)
          JOIN pg_proc p ON p.oid=to_regprocedure(legacy.signature)
          CROSS JOIN pg_roles runtime_role
          CROSS JOIN pg_roles fencer_role
         WHERE runtime_role.rolname='knowcraft_gameplay_runtime'
           AND fencer_role.rolname='knowcraft_gameplay_fencer'
           AND (EXISTS (
                 SELECT 1
                   FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                  WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
               )
            OR has_function_privilege(runtime_role.oid,p.oid,'EXECUTE')
            OR has_function_privilege(fencer_role.oid,p.oid,'EXECUTE'))
      ) THEN 'PASS' ELSE 'FAIL' END,
      'legacy_function_acl',
      'unverified fence/commit and attestation helper are not executable by PUBLIC/runtime/fencer'

    UNION ALL
    SELECT
      CASE WHEN to_regclass('public.gameplay_coordinator_signing_keys') IS NOT NULL
             AND (SELECT count(*) FROM pg_roles
                   WHERE rolname IN ('knowcraft_gameplay_runtime','knowcraft_gameplay_fencer'))=2
             AND NOT EXISTS (
               SELECT 1
                 FROM pg_roles r
                WHERE r.rolname IN ('knowcraft_gameplay_runtime','knowcraft_gameplay_fencer',
                                    'knowcraft_gameplay_runtime_login','knowcraft_gameplay_fencer_login')
                  AND (
                    has_table_privilege(r.oid,to_regclass('public.gameplay_coordinator_signing_keys'),'SELECT')
                    OR has_table_privilege(r.oid,to_regclass('public.gameplay_coordinator_signing_keys'),'INSERT')
                    OR has_table_privilege(r.oid,to_regclass('public.gameplay_coordinator_signing_keys'),'UPDATE')
                    OR has_table_privilege(r.oid,to_regclass('public.gameplay_coordinator_signing_keys'),'DELETE')
                    OR has_table_privilege(r.oid,to_regclass('public.gameplay_coordinator_signing_keys'),'TRUNCATE')
                    OR has_table_privilege(r.oid,to_regclass('public.gameplay_coordinator_signing_keys'),'TRIGGER')
                  )
             )
             AND NOT EXISTS (
               SELECT 1
                 FROM aclexplode((SELECT relacl FROM pg_class
                                   WHERE oid=to_regclass('public.gameplay_coordinator_signing_keys'))) a
                WHERE a.grantee=0
             )
           THEN 'PASS' ELSE 'FAIL' END,
      'coordinator_key_registry',
      'key registry exists and is not readable/writable by runtime or fencer roles'

    UNION ALL
    SELECT
      CASE WHEN EXISTS (
        SELECT 1 FROM pg_roles
         WHERE rolname='knowcraft_gameplay_reconciler'
           AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolbypassrls
      )
      AND to_regclass('public.gameplay_command_reconciliations') IS NOT NULL
      AND to_regprocedure('public.gameplay_reconcile_command(text,text,text,text,text,text)') IS NOT NULL
      AND EXISTS (
          SELECT 1 FROM pg_auth_members m
          JOIN pg_roles member_role ON member_role.oid=m.member
          WHERE m.roleid=(SELECT oid FROM pg_roles WHERE rolname='knowcraft_gameplay_reconciler')
            AND member_role.rolcanlogin
            AND NOT member_role.rolsuper
            AND NOT member_role.rolcreaterole
            AND NOT member_role.rolbypassrls
            AND NOT pg_has_role(member_role.oid,'knowcraft_gameplay_runtime','MEMBER')
            AND NOT pg_has_role(member_role.oid,'knowcraft_gameplay_fencer','MEMBER')
            AND NOT pg_has_role(member_role.oid,
                (SELECT relowner FROM pg_class
                  WHERE oid=to_regclass('public.gameplay_command_reconciliations')),
                'MEMBER')
      )
      AND NOT pg_has_role('knowcraft_gameplay_reconciler',
          (SELECT relowner FROM pg_class
            WHERE oid=to_regclass('public.gameplay_command_reconciliations')),
          'MEMBER')
      AND NOT has_schema_privilege('knowcraft_gameplay_reconciler','public','CREATE')
      AND NOT EXISTS (
          SELECT 1 FROM pg_auth_members m
          JOIN pg_roles member_role ON member_role.oid=m.member
          WHERE m.roleid=(SELECT oid FROM pg_roles WHERE rolname='knowcraft_gameplay_reconciler')
            AND has_schema_privilege(member_role.oid,'public','CREATE')
      )
      AND NOT pg_has_role('knowcraft_gameplay_runtime_login',
          'knowcraft_gameplay_reconciler','MEMBER')
      AND NOT pg_has_role('knowcraft_gameplay_fencer_login',
          'knowcraft_gameplay_reconciler','MEMBER')
      AND NOT EXISTS (
          SELECT 1 FROM pg_proc p,
               LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.oid=to_regprocedure(
               'public.gameplay_reconcile_command(text,text,text,text,text,text)')
             AND a.grantee=0 AND a.privilege_type='EXECUTE'
      )
      AND has_function_privilege('knowcraft_gameplay_reconciler',
          'public.gameplay_reconcile_command(text,text,text,text,text,text)','EXECUTE')
      AND NOT has_function_privilege('knowcraft_gameplay_runtime',
          'public.gameplay_reconcile_command(text,text,text,text,text,text)','EXECUTE')
      AND NOT has_function_privilege('knowcraft_gameplay_fencer',
          'public.gameplay_reconcile_command(text,text,text,text,text,text)','EXECUTE')
      AND NOT EXISTS (
          SELECT 1 FROM pg_class c,
               LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
           WHERE c.oid=to_regclass('public.gameplay_command_reconciliations')
             AND a.grantee=0
      )
      AND has_table_privilege('knowcraft_gameplay_reconciler',
          'public.gameplay_command_reconciliations','SELECT')
      AND NOT EXISTS (
          SELECT 1
            FROM (VALUES
              ('knowcraft_gameplay_runtime'),
              ('knowcraft_gameplay_fencer'),
              ('knowcraft_gameplay_runtime_login'),
              ('knowcraft_gameplay_fencer_login'),
              ('knowcraft_gameplay_reconciler')
            ) AS roles(role_name)
           WHERE has_table_privilege(roles.role_name,
                     'public.gameplay_command_reconciliations','INSERT')
              OR has_table_privilege(roles.role_name,
                     'public.gameplay_command_reconciliations','UPDATE')
              OR has_table_privilege(roles.role_name,
                     'public.gameplay_command_reconciliations','DELETE')
              OR has_table_privilege(roles.role_name,
                     'public.gameplay_command_reconciliations','TRUNCATE')
              OR has_table_privilege(roles.role_name,
                     'public.gameplay_command_reconciliations','TRIGGER')
      )
      THEN 'PASS' ELSE 'FAIL' END,
      'operator_reconciliation_boundary',
      'audited reconciliation procedure is callable only by the dedicated NOLOGIN operator role; runtime/fencer cannot read or write the audit table'

    UNION ALL
    SELECT
      CASE WHEN
        EXISTS (SELECT 1 FROM pg_roles
                 WHERE rolname='knowcraft_gameplay_event_consumer'
                   AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolbypassrls)
        AND EXISTS (SELECT 1 FROM pg_roles
                     WHERE rolname='knowcraft_gameplay_event_consumer_login'
                       AND rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolbypassrls)
        AND pg_has_role('knowcraft_gameplay_event_consumer_login',
                        'knowcraft_gameplay_event_consumer','MEMBER')
        AND NOT EXISTS (
          SELECT 1 FROM pg_auth_members
           WHERE member=(SELECT oid FROM pg_roles
                          WHERE rolname='knowcraft_gameplay_event_consumer')
        )
        AND (SELECT count(*) FROM pg_auth_members
              WHERE roleid=(SELECT oid FROM pg_roles
                             WHERE rolname='knowcraft_gameplay_event_consumer'))=1
        AND (SELECT count(*) FROM pg_auth_members
              WHERE member=(SELECT oid FROM pg_roles
                             WHERE rolname='knowcraft_gameplay_event_consumer_login'))=1
        AND NOT pg_has_role('knowcraft_gameplay_event_consumer_login',
                            'knowcraft_gameplay_runtime','MEMBER')
        AND NOT pg_has_role('knowcraft_gameplay_event_consumer_login',
                            'knowcraft_gameplay_fencer','MEMBER')
        AND NOT pg_has_role('knowcraft_gameplay_event_consumer_login',
                            'knowcraft_gameplay_reconciler','MEMBER')
        AND NOT has_schema_privilege('knowcraft_gameplay_event_consumer','public','CREATE')
        AND NOT has_schema_privilege('knowcraft_gameplay_event_consumer_login','public','CREATE')
        AND NOT EXISTS (
          SELECT 1 FROM required_tables t
           JOIN pg_class c ON c.oid=to_regclass('public.'||t.name)
           CROSS JOIN (VALUES
             ('knowcraft_gameplay_event_consumer'),
             ('knowcraft_gameplay_event_consumer_login')
           ) AS principals(role_name)
           WHERE has_table_privilege(principals.role_name,c.oid,'SELECT')
              OR has_table_privilege(principals.role_name,c.oid,'INSERT')
              OR has_table_privilege(principals.role_name,c.oid,'UPDATE')
              OR has_table_privilege(principals.role_name,c.oid,'DELETE')
              OR has_table_privilege(principals.role_name,c.oid,'TRUNCATE')
              OR has_table_privilege(principals.role_name,c.oid,'TRIGGER')
              OR has_any_column_privilege(principals.role_name,c.oid,'SELECT')
              OR has_any_column_privilege(principals.role_name,c.oid,'INSERT')
              OR has_any_column_privilege(principals.role_name,c.oid,'UPDATE')
        )
        AND to_regclass('public.gameplay_event_inbox') IS NOT NULL
        AND NOT pg_has_role('knowcraft_gameplay_event_consumer',
            (SELECT relowner FROM pg_class
              WHERE oid=to_regclass('public.gameplay_event_inbox')),'MEMBER')
        AND has_table_privilege('knowcraft_gameplay_event_consumer',
            'public.gameplay_event_inbox','SELECT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer',
            'public.gameplay_event_inbox','INSERT')
        AND NOT has_table_privilege('knowcraft_gameplay_event_consumer',
            'public.gameplay_event_inbox','DELETE')
        AND NOT has_table_privilege('knowcraft_gameplay_event_consumer',
            'public.gameplay_event_inbox','TRUNCATE')
        AND NOT has_table_privilege('knowcraft_gameplay_event_consumer',
            'public.gameplay_event_inbox','TRIGGER')
        AND has_table_privilege('knowcraft_gameplay_event_consumer_login',
            'public.gameplay_event_inbox','SELECT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer_login',
            'public.gameplay_event_inbox','INSERT')
        AND NOT has_table_privilege('knowcraft_gameplay_event_consumer_login',
            'public.gameplay_event_inbox','DELETE')
        AND NOT has_table_privilege('knowcraft_gameplay_event_consumer_login',
            'public.gameplay_event_inbox','TRUNCATE')
        AND NOT has_table_privilege('knowcraft_gameplay_event_consumer_login',
            'public.gameplay_event_inbox','TRIGGER')
        AND has_column_privilege('knowcraft_gameplay_event_consumer_login',
            'public.gameplay_event_inbox','status','UPDATE')
        AND has_column_privilege('knowcraft_gameplay_event_consumer_login',
            'public.gameplay_event_inbox','processed_at','UPDATE')
        AND has_column_privilege('knowcraft_gameplay_event_consumer',
            'public.gameplay_event_inbox','status','UPDATE')
        AND has_column_privilege('knowcraft_gameplay_event_consumer',
            'public.gameplay_event_inbox','processed_at','UPDATE')
        AND NOT EXISTS (
          SELECT 1 FROM information_schema.columns col
           WHERE col.table_schema='public' AND col.table_name='gameplay_event_inbox'
             AND col.column_name NOT IN ('status','processed_at')
             AND has_column_privilege('knowcraft_gameplay_event_consumer',
                 'public.gameplay_event_inbox',col.column_name,'UPDATE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM information_schema.columns col
           WHERE col.table_schema='public' AND col.table_name='gameplay_event_inbox'
             AND col.column_name NOT IN ('status','processed_at')
             AND has_column_privilege('knowcraft_gameplay_event_consumer_login',
                 'public.gameplay_event_inbox',col.column_name,'UPDATE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM (VALUES
            ('knowcraft_gameplay_event_consumer'),
            ('knowcraft_gameplay_event_consumer_login')
          ) AS principals(role_name)
           WHERE has_table_privilege(principals.role_name,
                     'public.gameplay_coordinator_signing_keys','SELECT')
              OR has_table_privilege(principals.role_name,
                     'public.gameplay_coordinator_signing_keys','INSERT')
              OR has_table_privilege(principals.role_name,
                     'public.gameplay_coordinator_signing_keys','UPDATE')
              OR has_table_privilege(principals.role_name,
                     'public.gameplay_coordinator_signing_keys','DELETE')
              OR has_table_privilege(principals.role_name,
                     'public.gameplay_command_reconciliations','SELECT')
              OR has_table_privilege(principals.role_name,
                     'public.gameplay_command_reconciliations','INSERT')
              OR has_table_privilege(principals.role_name,
                     'public.gameplay_command_reconciliations','UPDATE')
              OR has_table_privilege(principals.role_name,
                     'public.gameplay_command_reconciliations','DELETE')
              OR has_any_column_privilege(principals.role_name,
                     'public.gameplay_coordinator_signing_keys','SELECT')
              OR has_any_column_privilege(principals.role_name,
                     'public.gameplay_coordinator_signing_keys','INSERT')
              OR has_any_column_privilege(principals.role_name,
                     'public.gameplay_coordinator_signing_keys','UPDATE')
              OR has_any_column_privilege(principals.role_name,
                     'public.gameplay_command_reconciliations','SELECT')
              OR has_any_column_privilege(principals.role_name,
                     'public.gameplay_command_reconciliations','INSERT')
              OR has_any_column_privilege(principals.role_name,
                     'public.gameplay_command_reconciliations','UPDATE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM information_schema.columns col
           WHERE col.table_schema='public' AND col.table_name='gameplay_event_inbox'
             AND col.column_name NOT IN ('status','processed_at')
             AND has_column_privilege('knowcraft_gameplay_event_consumer_login',
                 'public.gameplay_event_inbox',col.column_name,'UPDATE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM pg_roles r
           WHERE r.rolname IN ('knowcraft_gameplay_runtime','knowcraft_gameplay_fencer',
                               'knowcraft_gameplay_reconciler')
             AND (
               has_table_privilege(r.oid,'public.gameplay_event_inbox','SELECT')
               OR has_table_privilege(r.oid,'public.gameplay_event_inbox','INSERT')
               OR has_table_privilege(r.oid,'public.gameplay_event_inbox','UPDATE')
               OR has_table_privilege(r.oid,'public.gameplay_event_inbox','DELETE')
               OR has_table_privilege(r.oid,'public.gameplay_event_inbox','TRUNCATE')
             )
        )
        AND NOT EXISTS (
          SELECT 1 FROM aclexplode((SELECT relacl FROM pg_class
                                     WHERE oid=to_regclass('public.gameplay_event_inbox'))) a
           WHERE a.grantee=0
        )
      THEN 'PASS' ELSE 'FAIL' END,
      'event_consumer_inbox_boundary',
      'dedicated consumer login can insert/read Inbox and update only processing columns; gameplay runtime/fencer/reconciler cannot access it'

    UNION ALL
    SELECT
      CASE WHEN
        to_regclass('public.gameplay_headquarters_assignment_reports') IS NOT NULL
        AND NOT pg_has_role('knowcraft_gameplay_event_consumer',
          (SELECT relowner FROM pg_class
            WHERE oid=to_regclass('public.gameplay_headquarters_assignment_reports')),'MEMBER')
        AND has_table_privilege('knowcraft_gameplay_event_consumer',
          'public.gameplay_headquarters_assignment_reports','SELECT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer',
          'public.gameplay_headquarters_assignment_reports','INSERT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer_login',
          'public.gameplay_headquarters_assignment_reports','SELECT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer_login',
          'public.gameplay_headquarters_assignment_reports','INSERT')
        AND NOT EXISTS (
          SELECT 1 FROM (VALUES
            ('knowcraft_gameplay_event_consumer'),
            ('knowcraft_gameplay_event_consumer_login')
          ) AS principals(role_name)
          WHERE has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','UPDATE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','DELETE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','TRUNCATE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','TRIGGER')
             OR has_any_column_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','UPDATE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM (VALUES
            ('knowcraft_gameplay_runtime'),
            ('knowcraft_gameplay_fencer'),
            ('knowcraft_gameplay_reconciler'),
            ('knowcraft_gameplay_runtime_login'),
            ('knowcraft_gameplay_fencer_login')
          ) AS principals(role_name)
          WHERE pg_has_role(principals.role_name,
              (SELECT relowner FROM pg_class
                WHERE oid=to_regclass('public.gameplay_headquarters_assignment_reports')),
              'MEMBER')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','SELECT')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','INSERT')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','UPDATE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_reports','DELETE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM aclexplode((SELECT relacl FROM pg_class
              WHERE oid=to_regclass('public.gameplay_headquarters_assignment_reports'))) a
          WHERE a.grantee=0
        )
      THEN 'PASS' ELSE 'FAIL' END,
      'headquarters_assignment_report_projection',
      'consumer can append/read reports only; runtime/fencer/operator and PUBLIC have no access'

    UNION ALL
    SELECT
      CASE WHEN
        to_regclass('public.gameplay_headquarters_assignment_report_conflicts') IS NOT NULL
        AND NOT pg_has_role('knowcraft_gameplay_event_consumer',
          (SELECT relowner FROM pg_class
            WHERE oid=to_regclass('public.gameplay_headquarters_assignment_report_conflicts')),'MEMBER')
        AND has_table_privilege('knowcraft_gameplay_event_consumer',
          'public.gameplay_headquarters_assignment_report_conflicts','SELECT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer',
          'public.gameplay_headquarters_assignment_report_conflicts','INSERT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer_login',
          'public.gameplay_headquarters_assignment_report_conflicts','SELECT')
        AND has_table_privilege('knowcraft_gameplay_event_consumer_login',
          'public.gameplay_headquarters_assignment_report_conflicts','INSERT')
        AND NOT EXISTS (
          SELECT 1 FROM (VALUES
            ('knowcraft_gameplay_event_consumer'),
            ('knowcraft_gameplay_event_consumer_login')
          ) AS principals(role_name)
          WHERE has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','UPDATE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','DELETE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','TRUNCATE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','TRIGGER')
             OR has_any_column_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','UPDATE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM (VALUES
            ('knowcraft_gameplay_runtime'),
            ('knowcraft_gameplay_fencer'),
            ('knowcraft_gameplay_reconciler'),
            ('knowcraft_gameplay_runtime_login'),
            ('knowcraft_gameplay_fencer_login')
          ) AS principals(role_name)
          WHERE pg_has_role(principals.role_name,
              (SELECT relowner FROM pg_class
                WHERE oid=to_regclass('public.gameplay_headquarters_assignment_report_conflicts')),
              'MEMBER')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','SELECT')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','INSERT')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','UPDATE')
             OR has_table_privilege(principals.role_name,
              'public.gameplay_headquarters_assignment_report_conflicts','DELETE')
        )
        AND NOT EXISTS (
          SELECT 1 FROM aclexplode((SELECT relacl FROM pg_class
              WHERE oid=to_regclass('public.gameplay_headquarters_assignment_report_conflicts'))) a
          WHERE a.grantee=0
        )
      THEN 'PASS' ELSE 'FAIL' END,
      'headquarters_assignment_report_conflicts',
      'consumer can append/read conflict audit rows only; runtime/fencer/operator and PUBLIC have no access'

    UNION ALL
    SELECT
      CASE WHEN EXISTS (
        SELECT 1
          FROM pg_proc verifier
          JOIN pg_proc crypto
            ON crypto.oid=to_regprocedure('pgsodium.crypto_sign_verify_detached(bytea,bytea,bytea)')
         WHERE verifier.oid=to_regprocedure(
           'public.gameplay_verify_coordinator_attestation(text,text,text,bigint,text,bigint,text,bigint,timestamptz,text,bytea,bytea)')
           AND has_function_privilege(pg_get_userbyid(verifier.proowner), crypto.oid, 'EXECUTE')
      ) THEN 'PASS' ELSE 'FAIL' END,
      'procedure_owner_crypto_privilege',
      'SECURITY DEFINER verifier owner has EXECUTE on pgsodium detached-signature verification'
)
SELECT status, check_name, detail FROM checks ORDER BY
  CASE status WHEN 'FAIL' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END,
  check_name;
SQL
)

printf 'Knowcraft PostgreSQL Gate A verification\n'
REPORT=$(psql "$DB_URL" -X -v ON_ERROR_STOP=1 -P pager=off -At -F $'\t' -c "$SQL")
printf '%s\n' "$REPORT" | while IFS=$'\t' read -r status name detail; do
  printf '[%s] %s — %s\n' "$status" "$name" "$detail"
done

if grep -q '^FAIL' <<<"$REPORT"; then
  printf '\nGate A: FAIL — resolve every failed check before enabling the runtime.\n'
  exit 1
fi
if grep -q '^WARN' <<<"$REPORT"; then
  printf '\nGate A: INCOMPLETE — review warnings and confirm the migration principal configuration.\n'
  exit 3
fi
printf '\nGate A: PASS — catalog-level checks succeeded. This does not replace a controlled negative test of credentials or an independent security review.\n'
