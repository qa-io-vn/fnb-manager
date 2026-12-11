# Runs inside the drill's own container (sh -s), never in a stack: gives the bare database the platform's schemas the
# data expects. /restore/platform-raw.sql holds their definition: the archive's platform-schema.sql and
# storage-schema.sql, or what the caller copied in. PLATFORM_SCHEMAS names the schemas the data needs.
set -e
cd /restore
for schema in $PLATFORM_SCHEMAS; do
	grep -q -E "^CREATE SCHEMA( IF NOT EXISTS)? \"$schema\"" platform-raw.sql || { echo "MISSING|$schema"; exit 3; }
done
defined="$(sed -n -E 's/^CREATE SCHEMA( IF NOT EXISTS)? "([^"]+)".*/\2/p' platform-raw.sql | sort -u | tr '\n' ' ')"
for schema in $defined; do
	case "$schema" in
		auth|storage|supabase_functions|supabase_migrations|realtime|graphql|graphql_public|pgbouncer) ;;
		*) echo "UNEXPECTED|$schema"; exit 3 ;;
	esac
done
# Policies on the platform's tables are the application's own: they call its functions, which do not exist before
# the schema is restored. They are taken out here and applied at the end of the restore (restore.sh).
awk '/^CREATE POLICY / { skip = 1 } skip { if ($0 ~ /;[[:space:]]*$/) skip = 0; next } { print }' platform-raw.sql > platform.sql
# Roles the definition names and a bare database lacks (a stack creates them when it starts).
{
	grep -o -E 'OWNER TO "[a-z_0-9]+"' platform.sql | sed -E 's/.*"([^"]+)"/\1/'
	grep -E '^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES) ' platform.sql | grep -o -E '(TO|FROM|FOR ROLE) "[a-z_0-9]+"' | sed -E 's/.*"([^"]+)"/\1/'
} | sort -u > roles-needed
psql -U supabase_admin -d postgres -X -q -At -c "select rolname from pg_roles" | sort -u > roles-present
{
	for role in $(comm -23 roles-needed roles-present); do echo "CREATE ROLE \"$role\" NOLOGIN;"; echo "ROLE|$role" >&2; done
	for schema in $defined; do echo "DROP SCHEMA IF EXISTS \"$schema\" CASCADE;"; done
	cat platform.sql
} 2> roles-created | psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction > platform.log 2>&1 || {
	grep -E '(ERROR|FATAL):' platform.log | head -5
	exit 1
}
cat roles-created
psql -U supabase_admin -d postgres -X -q -At -c "select 'TABLES|' || table_schema || '|' || count(*) from information_schema.tables where table_type = 'BASE TABLE' and table_schema = any (string_to_array('$(echo $defined | sed 's/ $//')', ' ')) group by table_schema order by 1"
