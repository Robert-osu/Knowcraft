#!/usr/bin/env bash
# Audited, operator-only resolution of one ambiguous EXECUTING command receipt.
set -euo pipefail

DB_URL="${KNOWCRAFT_GAMEPLAY_RECONCILER_DATABASE_URL:-}"
if [[ -z "$DB_URL" ]]; then
  printf '[FAIL] Set KNOWCRAFT_GAMEPLAY_RECONCILER_DATABASE_URL to a dedicated operator connection.\n' >&2
  exit 2
fi
if ! command -v psql >/dev/null 2>&1; then
  printf '[FAIL] psql is not installed or not on PATH.\n' >&2
  exit 2
fi
if [[ "$#" -ne 6 ]]; then
  printf 'Usage: %s WORLD_ID SOURCE_ID COMMAND_ID SEMANTIC_FINGERPRINT REQUEUE|FAIL REASON\n' "$0" >&2
  exit 2
fi

WORLD_ID="$1"
SOURCE_ID="$2"
COMMAND_ID="$3"
FINGERPRINT="$4"
DECISION="$5"
REASON="$6"

for value in "$WORLD_ID" "$SOURCE_ID" "$COMMAND_ID" "$FINGERPRINT" "$REASON"; do
  if [[ -z "$value" ]]; then
    printf '[FAIL] All identity fields and a reason are required.\n' >&2
    exit 2
  fi
done
if [[ "$DECISION" != "REQUEUE" && "$DECISION" != "FAIL" ]]; then
  printf '[FAIL] Decision must be REQUEUE or FAIL.\n' >&2
  exit 2
fi
if (( ${#REASON} < 20 || ${#REASON} > 2000 )); then
  printf '[FAIL] Reason must contain 20..2000 characters.\n' >&2
  exit 2
fi

# psql variable interpolation uses SQL-literal quoting; the connection URL is never printed.
psql "$DB_URL" -X -v ON_ERROR_STOP=1 -P pager=off -At \
  -v world_id="$WORLD_ID" \
  -v source_id="$SOURCE_ID" \
  -v command_id="$COMMAND_ID" \
  -v fingerprint="$FINGERPRINT" \
  -v decision="$DECISION" \
  -v reason="$REASON" \
  -c "SELECT public.gameplay_reconcile_command(
        :'world_id', :'source_id', :'command_id', :'fingerprint',
        :'decision', :'reason'
      );"
