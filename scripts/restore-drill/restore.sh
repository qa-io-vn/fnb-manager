# Runs inside the drill's database container (sh -s): restores /restore in ONE transaction, in the order Supabase
# documents: roles, schema, then the data with triggers off. After the data: the migration history (migrations.sql)
# and the application's policies on the platform's tables (from storage-schema.sql and platform-schema.sql).
# FLAVOUR is "docker" (a bare database that got the platform's schemas from the archive) or "stack" (a throwaway
# Supabase stack, whose services made them).
#
# It runs as role postgres, which is no superuser, because that is the role a recovery into a cloud project has
# (docs/operations.md 4.10, whose block is these statements in this order): what that role may not do fails here
# first. Two things follow from it:
#   - Before anything is created, the rights a new project gives anon, authenticated and service_role on every new
#     table, function and sequence of schema public are taken away. A dump cannot take them back: it knows the rights
#     each object had, not the defaults of the database it is restored into, and it revokes from PUBLIC only. Without
#     these three lines every table and function of public is open to the API's roles after a restore. schema.sql
#     ends with the default privileges production had, so the defaults are production's again afterwards.
#   - A rows block without rows is left out for the platform's tables. postgres may not write every one of them
#     (storage.buckets_vectors, for one), and an empty block restores nothing. The application's own blocks stay,
#     empty or not, so a table the schema lacks still stops the restore.
# psql runs with VERBOSITY=terse and its whole output stays in /restore/restore.log inside the container: a failing
# row's values (DETAIL, CONTEXT) are never written, and only ERROR and FATAL lines leave the container. When psql
# stops without one, a CLASS line says what kind of line stopped it, never the line.
cd /restore
# Only the archive's own definitions count: a policy copied from another database is not in this backup.
: > policies.sql
for file in storage-schema.sql platform-schema.sql; do
	if [ -f "$file" ]; then
		awk '/^CREATE POLICY / { keep = 1 } keep { print; if ($0 ~ /;[[:space:]]*$/) keep = 0 }' "$file" >> policies.sql
	fi
done
rows() {
	awk 'r { print; if ($0 == "\\.") r = 0; next } h != "" { if ($0 == "\\.") { h = ""; next } print h; h = ""; r = 1; print; next } /^COPY "[^"]+"\."[^"]+" \(.*\) FROM stdin;$/ { if ($0 ~ /^COPY "(public|app)"\./) { r = 1; print } else h = $0; next } { print }' "$1"
}
{
	echo 'ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON TABLES FROM "anon", "authenticated", "service_role";'
	echo 'ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON FUNCTIONS FROM "anon", "authenticated", "service_role";'
	echo 'ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON SEQUENCES FROM "anon", "authenticated", "service_role";'
	cat roles.sql schema.sql
	echo 'SET session_replication_role = replica;'
	rows data.sql
	if [ -f auth-data.sql ] && ! grep -q -E '^COPY "auth"\.' data.sql; then
		echo 'SET session_replication_role = replica;'
		rows auth-data.sql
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
} | psql -U postgres -d postgres -X -q -At -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction > restore.log 2>&1
status=$?
if [ "$status" -ne 0 ]; then
	if grep -q -E '(ERROR|FATAL):' restore.log; then
		grep -E '(ERROR|FATAL):' restore.log | head -5
	elif grep -q 'invalid command' restore.log; then
		echo 'CLASS|command'
	elif grep -q -E '^psql: error: ' restore.log; then
		echo 'CLASS|connection'
	else
		echo 'CLASS|other'
	fi
fi
echo "POLICIES|$(grep -c '^CREATE POLICY ' policies.sql || true)"
exit "$status"
