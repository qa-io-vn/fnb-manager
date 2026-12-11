# Runs inside the drill's database container (sh -s) after the restore: counts every table and compares (verify.sql).
# APPLY_CRON=1 also runs the backup's cron-jobs.sql, which only the drill's own container may do.
cd /restore
has_expect=0
if [ -s expected.json ]; then has_expect=1; fi
has_manifest=0
if [ -s manifest.json ]; then has_manifest=1; fi
apply_cron=0
if [ "$APPLY_CRON" = "1" ] && [ -s cron-jobs.sql ]; then apply_cron=1; fi
psql -U supabase_admin -d postgres -X -q -At -v VERBOSITY=terse \
	-v has_expect="$has_expect" -v has_manifest="$has_manifest" -v apply_cron="$apply_cron" -f verify.sql > verify.log 2>&1
status=$?
# Lines of the report only: an error line is cut down by the caller, and cron.schedule's answers (job ids) are dropped.
grep -E '^(  |RESULT\|)|(ERROR|FATAL):' verify.log
echo "PSQL_EXIT|$status"
