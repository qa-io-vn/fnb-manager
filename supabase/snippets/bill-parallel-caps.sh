#!/usr/bin/env bash
# Concurrency test of the staff-mode caps (pgTAP cannot run parallel sessions): commits a scratch tenant with a
# staff member whose bill_staff_shift_cap is 3, fires 8 staff_submit_bill calls in parallel sessions, expects
# exactly 3 bills, and deletes the scratch tenant. Local stack only; never the real tenant.
#   bash supabase/snippets/bill-parallel-caps.sh [container]
# The container is the argument, else BILL_CAPS_CONTAINER, else supabase_db_<SUPABASE_PROJECT_ID> (a scratch stack sets
# its own project id; the release check's throwaway stack sets fnb_release_check), else supabase_db_ and the project_id
# of supabase/config.toml. The shared stack's container (supabase_db_FNB_Managment) is refused unless
# BILL_CAPS_ALLOW_SHARED=1, since the script commits and deletes rows; scripts/regression.mjs allows it on a GitHub
# runner, whose fresh stack carries the repository's project id.
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "$0")" && pwd)"
SHARED=supabase_db_FNB_Managment
PROJECT="${SUPABASE_PROJECT_ID:-}"
if [ -z "$PROJECT" ]; then
  PROJECT="$(grep -m 1 '^project_id *=' "$HERE/../config.toml" | cut -d '"' -f 2)"
fi
C="${1:-${BILL_CAPS_CONTAINER:-supabase_db_${PROJECT:-FNB_Managment}}}"
if [ "$C" = "$SHARED" ] && [ "${BILL_CAPS_ALLOW_SHARED:-}" != "1" ]; then
  echo "refused: $C is the shared stack's database; run against a scratch stack (SUPABASE_PROJECT_ID or BILL_CAPS_CONTAINER) or set BILL_CAPS_ALLOW_SHARED=1" >&2
  exit 2
fi
STORE=ffffffff-ffff-4fff-8fff-000000029901
USER_ID=eeeeeeee-eeee-4eee-8eee-000000029901
cleanup() {
  docker exec "$C" psql -U postgres -q -c "drop table if exists public.conc_codes; delete from public.tenants where id = 'dddddddd-dddd-4ddd-8ddd-000000029901'; delete from auth.users where id = '$USER_ID';" >/dev/null
}
trap cleanup EXIT
cleanup
SRC="$HERE/bill-parallel-caps.sql"
if command -v cygpath >/dev/null; then SRC="$(cygpath -w "$SRC")"; fi
docker cp "$SRC" "$C:/tmp/bill-parallel-caps.sql"
docker exec "$C" psql -U postgres -v ON_ERROR_STOP=1 -q -f /tmp/bill-parallel-caps.sql
for n in 1 2 3 4 5 6 7 8; do
  docker exec "$C" psql -U postgres -At -c "select set_config('request.jwt.claims', '{\"sub\":\"$USER_ID\",\"role\":\"authenticated\"}', false) is null; select app.staff_submit_bill('$STORE', (select code from public.conc_codes where n = $n), 'P-$n', 60000) ->> 'state'" >/dev/null &
done
wait
COUNT="$(docker exec "$C" psql -U postgres -At -c "select count(*) from public.bill_captures where store_id = '$STORE'")"
if [ "$COUNT" = "3" ]; then
  echo "ok: 8 parallel bills against a cap of 3 recorded exactly 3"
else
  echo "not ok: expected 3 bills, found $COUNT" >&2
  exit 1
fi
