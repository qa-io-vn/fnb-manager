# Runs inside the drill's database container (sh -s), in /restore, after the archive was unpacked there.
# Says what the archive holds, without printing a row: each file with its size and hash, the rows every COPY block
# carries (written to dumped.tsv for the count step), and the schemas the data writes into that the schema dump does
# not create itself (the platform's: auth, storage, ...).
set -e
cd /restore
for file in roles.sql schema.sql data.sql auth-data.sql migrations.sql storage-schema.sql platform-schema.sql cron-jobs.sql manifest.json; do
	if [ -f "$file" ]; then
		echo "FILE|$file|$(wc -c < "$file" | tr -d ' ')|$(sha256sum "$file" | cut -d' ' -f1)"
	fi
done
# Members that are not pieces the workflow packs. Nothing reads them; the caller says how many there are.
other=0
for entry in * .[!.]*; do
	if [ ! -e "$entry" ] && [ ! -L "$entry" ]; then continue; fi
	case "$entry" in
		roles.sql|schema.sql|data.sql|auth-data.sql|migrations.sql|storage-schema.sql|platform-schema.sql|cron-jobs.sql|manifest.json) ;;
		*) other=$((other + 1)) ;;
	esac
done
echo "OTHER|$other"
# The workflow's two snapshots. Its manifest step removes them, so one that is still here says that step did not run.
for file in before.json after.json; do
	if [ -e "$file" ]; then echo "SNAPSHOT|$file"; fi
done
[ -f data.sql ] || exit 0
# An older backup kept the auth rows apart; they are restored only when the data dump has none.
sources="data.sql"
if [ -f auth-data.sql ] && ! grep -q -E '^COPY "auth"\.' data.sql; then sources="$sources auth-data.sql"; echo "USES|auth-data.sql"; fi
if [ -f migrations.sql ]; then sources="$sources migrations.sql"; fi
# Rows per table as the dump holds them: the lines between each COPY header and its end marker. A row that looks
# like a header or like SQL is inside a block and is counted as a row.
# shellcheck disable=SC2086
cat $sources | awk '
	!incopy && /^COPY "[^"]+"\."[^"]+" \(.*\) FROM stdin;$/ { p = index($0, " ("); tbl = substr($0, 6, p - 6); incopy = 1; n = 0; next }
	incopy && $0 == "\\." { print tbl "\t" n; incopy = 0; next }
	incopy { n++ }
	END { if (incopy) print "UNFINISHED\t-1" }
' > dumped.tsv
if grep -q '^UNFINISHED' dumped.tsv; then echo "UNFINISHED|"; fi
if [ -n "$(cut -f1 dumped.tsv | sort | uniq -d | head -1)" ]; then echo "TWICE|"; fi
cut -f1 dumped.tsv | sed -n -E 's/^"([^"]+)"\..*/\1/p' | sort -u > data-schemas
{ sed -n -E 's/^CREATE SCHEMA( IF NOT EXISTS)? "([^"]+)".*/\2/p' schema.sql; echo public; } | sort -u > own-schemas
echo "NEEDED|$(comm -23 data-schemas own-schemas | tr '\n' ' ' | sed 's/ $//')"
echo "BLOCKS|$(grep -c -v '^UNFINISHED' dumped.tsv || true)"
