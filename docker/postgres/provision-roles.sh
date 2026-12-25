#!/bin/sh
set -eu

# Require independent random hex passwords so input is safe for psql's password prompts
# and needs no escaping when used in the documented connection strings.
valid_password() {
  case "$1" in *[!0-9a-f]*|'') return 1 ;; esac
  [ "${#1}" -ge 32 ]
}
if ! valid_password "$APP_DB_PASSWORD" || ! valid_password "$MIGRATION_DB_PASSWORD" || ! valid_password "$MCP_DB_PASSWORD" ||
   [ "$APP_DB_PASSWORD" = "$MIGRATION_DB_PASSWORD" ] || [ "$APP_DB_PASSWORD" = "$MCP_DB_PASSWORD" ] ||
   [ "$MIGRATION_DB_PASSWORD" = "$MCP_DB_PASSWORD" ] || [ "$APP_DB_PASSWORD" = "$PGPASSWORD" ] ||
   [ "$MIGRATION_DB_PASSWORD" = "$PGPASSWORD" ] || [ "$MCP_DB_PASSWORD" = "$PGPASSWORD" ]; then
  echo 'Set three distinct role passwords (generate each with openssl rand -hex 32).' >&2
  exit 1
fi

admin() { PGCONNECT_TIMEOUT=5 psql -X -w -h db -U repopilot -d repopilot -v ON_ERROR_STOP=1 "$@"; }

# Suppress raw database diagnostics. psql's \password sends a verifier, not the password.
if ! (
  set -e
  admin <<'SQL' &&
BEGIN;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['repopilot_app', 'repopilot_migration', 'repopilot_mcp'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I', role_name);
    END IF;
    EXECUTE format('ALTER ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT', role_name);
    IF EXISTS (SELECT FROM pg_auth_members WHERE member = to_regrole(role_name)) THEN
      RAISE EXCEPTION 'Unexpected role membership';
    END IF;
  END LOOP;
END $$;
REVOKE CREATE, TEMPORARY ON DATABASE repopilot FROM PUBLIC, repopilot_app, repopilot_mcp;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, repopilot_app, repopilot_mcp;
GRANT CONNECT ON DATABASE repopilot TO repopilot_app, repopilot_migration, repopilot_mcp;
GRANT USAGE ON SCHEMA public TO repopilot_app, repopilot_migration, repopilot_mcp;
GRANT CREATE ON SCHEMA public TO repopilot_migration;
ALTER TABLE IF EXISTS public.repositories OWNER TO repopilot_migration;
ALTER TABLE IF EXISTS public.code_chunks OWNER TO repopilot_migration;
ALTER TABLE IF EXISTS public.schema_migrations OWNER TO repopilot_migration;
COMMIT;
SQL
  printf '%s\n%s\n' "$APP_DB_PASSWORD" "$APP_DB_PASSWORD" | admin -c '\password repopilot_app' &&
  printf '%s\n%s\n' "$MIGRATION_DB_PASSWORD" "$MIGRATION_DB_PASSWORD" | admin -c '\password repopilot_migration' &&
  printf '%s\n%s\n' "$MCP_DB_PASSWORD" "$MCP_DB_PASSWORD" | admin -c '\password repopilot_mcp'
) >/dev/null 2>&1; then
  echo 'Could not provision database roles. Check bootstrap credentials and role configuration.' >&2
  exit 1
fi
echo 'Database roles provisioned. Run the migration command to apply runtime grants.'