# Runs inside the drill's database container (sh -s): restores /restore in ONE transaction as supabase_admin, in the
# order Supabase documents: roles, schema, then the data with triggers off. After the data: the migration history
# (migrations.sql) and the application's policies on the platform's tables (from storage-schema.sql and
# platform-schema.sql). FLAVOUR is "docker" (a bare database that got the platform's schemas from the archive) or
# "stack" (a throwaway Supabase stack, whose services made them).
# psql runs with VERBOSITY=terse and its whole output stays in /restore/restore.log inside the container: a failing
# row's values (DETAIL, CONTEXT) are never written, and only ERROR and FATAL lines leave the container.
cd /restore
# Only the archive's own definitions count: a policy copied from another database is not in this backup.
: > policies.sql
for file in storage-schema.sql platform-schema.sql; do
	if [ -f "$file" ]; then
		awk '/^CREATE POLICY / { keep = 1 } keep { print; if ($0 ~ /;[[:space:]]*$/) keep = 0 }' "$file" >> policies.sql
	fi
done
{
	cat roles.sql schema.sql
	echo 'SET session_replication_role = replica;'
	cat data.sql
	if [ -f auth-data.sql ] && ! grep -q -E '^COPY "auth"\.' data.sql; then
		echo 'SET session_replication_role = replica;'
		cat auth-data.sql
	fi
	if [ -f migrations.sql ]; then
		if [ "$FLAVOUR" = "stack" ]; then
			# A stack started without migrations may not have the history's tables yet (the CLI makes them on its first push).
			echo 'RESET ALL;'
			echo 'CREATE SCHEMA IF NOT EXISTS "supabase_migrations";'
			echo 'CREATE TABLE IF NOT EXISTS "supabase_migrations"."schema_migrations" ("version" "text" NOT NULL PRIMARY KEY, "statements" "text"[], "name" "text");'
			echo 'CREATE TABLE IF NOT EXISTS "supabase_migrations"."seed_files" ("path" "text" NOT NULL PRIMARY KEY, "hash" "text" NOT NULL);'
		fi
		echo 'SET session_replication_role = replica;'
		cat migrations.sql
	fi
	if [ -s policies.sql ]; then
		echo 'RESET ALL;'
		cat policies.sql
	fi
} | psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction > restore.log 2>&1
status=$?
if [ "$status" -ne 0 ]; then grep -E '(ERROR|FATAL):' restore.log | head -5; fi
echo "POLICIES|$(grep -c '^CREATE POLICY ' policies.sql || true)"
exit "$status"
