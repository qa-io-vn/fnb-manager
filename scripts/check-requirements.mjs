#!/usr/bin/env node
// Usage:
//   node scripts/check-requirements.mjs              recount docs/requirements.md and exit 1 when 8.1 or 8.2 disagrees
//   node scripts/check-requirements.mjs --write      rewrite the pie chart and the tables of 8.1 and 8.2 from the rows
//   node scripts/check-requirements.mjs --self-test  plant each kind of difference in a sample document and check it is found
//
// The requirement rows are the table rows of sections 3 and 4 whose first cell is an ID such as FR-TEN-01 or
// NFR-SEC-05; their last cells are the priority, the status and the tests. The check recomputes the counts per area
// and status (8.1, with the FR and NFR totals and the pie chart) and per priority and status (8.2) and prints every
// cell that differs, so a status changed in a row without its count, or a count changed without a row, fails.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const STATUSES = [
	"verified locally",
	"built",
	"in build",
	"designed",
	"planned",
	"waits for owner",
];
export const PRIORITIES = ["Must", "Should", "Could"];

const ROW = /^\| ((N?FR)-([A-Z0-9]+))-\d+ \|/;
const SECTION_END = /^## ([5-9]|\d{2,})\./;
const PIE_LINE = /^(\s*)"([^"]+)" : (\d+)\s*$/;
const PIE_TITLE = /^(\s*title Requirements by status on )(\S+)\s*$/;

function cellsOf(line) {
	return line
		.replace(/^\|\s?/, "")
		.replace(/\s?\|\s*$/, "")
		.split(" | ");
}

export function requirementRows(text) {
	const rows = [];
	const findings = [];
	const lines = text.split(/\r?\n/);
	for (const [index, line] of lines.entries()) {
		if (SECTION_END.test(line)) break;
		const match = ROW.exec(line);
		if (match === null) continue;
		const cells = cellsOf(line);
		const id = cells[0];
		const status = cells[cells.length - 2];
		const priority = cells[cells.length - 3];
		if (!STATUSES.includes(status)) {
			findings.push(
				`line ${index + 1}: ${id} has the unknown status "${status}"`,
			);
			continue;
		}
		if (!PRIORITIES.includes(priority)) {
			findings.push(
				`line ${index + 1}: ${id} has the unknown priority "${priority}"`,
			);
			continue;
		}
		rows.push({
			id,
			kind: match[2],
			area: `${match[2]}-${match[3]}`,
			status,
			priority,
		});
	}
	const seen = new Set();
	for (const row of rows) {
		if (seen.has(row.id)) findings.push(`${row.id} has more than one row`);
		seen.add(row.id);
	}
	return { rows, findings };
}

function emptyCounts() {
	return Object.fromEntries(STATUSES.map((status) => [status, 0]));
}

export function expectedCounts(rows) {
	const areas = new Map();
	const kinds = { FR: emptyCounts(), NFR: emptyCounts() };
	const priorities = Object.fromEntries(
		PRIORITIES.map((p) => [p, emptyCounts()]),
	);
	const all = emptyCounts();
	for (const row of rows) {
		if (!areas.has(row.area)) areas.set(row.area, emptyCounts());
		areas.get(row.area)[row.status] += 1;
		kinds[row.kind][row.status] += 1;
		priorities[row.priority][row.status] += 1;
		all[row.status] += 1;
	}
	return { areas, kinds, priorities, all };
}

function cell(value, bold) {
	if (value === 0) return "–";
	return bold ? `**${value}**` : String(value);
}

function sum(counts) {
	return STATUSES.reduce((total, status) => total + counts[status], 0);
}

function tableLine(label, counts, bold = false) {
	const values = STATUSES.map((status) => cell(counts[status], bold));
	return `| ${label} | ${values.join(" | ")} | ${cell(sum(counts), bold)} |`;
}

function parseCell(text) {
	const plain = text.replace(/\*\*/g, "").trim();
	if (plain === "–" || plain === "-" || plain === "") return 0;
	const value = Number(plain);
	return Number.isInteger(value) ? value : Number.NaN;
}

function documentedTables(text) {
	const lines = text.split(/\r?\n/);
	const start = lines.findIndex((line) => line.startsWith("### 8.1 "));
	const end = lines.findIndex((line) => line.startsWith("### 8.3 "));
	if (start < 0 || end < start) return null;
	const tables = new Map();
	const pie = new Map();
	let pieDate = null;
	for (let index = start; index < end; index += 1) {
		const line = lines[index];
		const pieMatch = PIE_LINE.exec(line);
		if (pieMatch) {
			pie.set(pieMatch[2], { value: Number(pieMatch[3]), index });
			continue;
		}
		const titleMatch = PIE_TITLE.exec(line);
		if (titleMatch) pieDate = { value: titleMatch[2], index };
		if (!line.startsWith("| ") || line.startsWith("|---")) continue;
		const cells = cellsOf(line);
		const label = cells[0].replace(/\*\*/g, "").trim();
		if (label === "Area" || label === "Priority") continue;
		tables.set(label, {
			values: cells.slice(1).map(parseCell),
			index,
		});
	}
	return { lines, start, end, tables, pie, pieDate };
}

export function compare(text) {
	const { rows, findings } = requirementRows(text);
	const documented = documentedTables(text);
	if (documented === null) {
		return {
			rows,
			findings: [...findings, "sections 8.1 and 8.2 were not found"],
		};
	}
	const counts = expectedCounts(rows);
	const expectedLines = new Map();
	for (const [area, areaCounts] of counts.areas)
		expectedLines.set(area, areaCounts);
	expectedLines.set("FR total", counts.kinds.FR);
	expectedLines.set("NFR total", counts.kinds.NFR);
	for (const [priority, priorityCounts] of Object.entries(counts.priorities)) {
		expectedLines.set(priority, priorityCounts);
	}
	for (const [label, expected] of expectedLines) {
		const row = documented.tables.get(label);
		const wanted = [
			...STATUSES.map((status) => expected[status]),
			sum(expected),
		];
		if (row === undefined) {
			findings.push(
				`8.1/8.2: no row "${label}"; the requirement rows give ${wanted.join(", ")}`,
			);
			continue;
		}
		const header = [...STATUSES, "Total"];
		for (const [position, value] of wanted.entries()) {
			if (row.values[position] !== value) {
				findings.push(
					`8.1/8.2 line ${row.index + 1}: ${label}, ${header[position]} says ${Number.isNaN(row.values[position]) ? "something that is not a count" : row.values[position]}, the requirement rows give ${value}`,
				);
			}
		}
	}
	for (const label of documented.tables.keys()) {
		if (!expectedLines.has(label)) {
			findings.push(`8.1/8.2: the row "${label}" matches no requirement row`);
		}
	}
	for (const status of STATUSES) {
		const slice = documented.pie.get(status);
		if (slice === undefined) {
			if (counts.all[status] > 0)
				findings.push(`8.1 pie chart: no slice "${status}"`);
			continue;
		}
		if (slice.value !== counts.all[status]) {
			findings.push(
				`8.1 pie chart line ${slice.index + 1}: "${status}" says ${slice.value}, the requirement rows give ${counts.all[status]}`,
			);
		}
	}
	return { rows, findings, counts, documented };
}

export function rewrite(text, date) {
	const { rows, findings } = requirementRows(text);
	if (findings.length > 0) return { text, findings };
	const documented = documentedTables(text);
	if (documented === null)
		return { text, findings: ["sections 8.1 and 8.2 were not found"] };
	const counts = expectedCounts(rows);
	const lines = [...documented.lines];
	const areaOrder = [...counts.areas.keys()];
	const fr = areaOrder.filter((area) => area.startsWith("FR-"));
	const nfr = areaOrder.filter((area) => area.startsWith("NFR-"));
	const header = `| Area | ${STATUSES.join(" | ")} | Total |`;
	const rule = `|---|${STATUSES.map(() => "---:").join("|")}|---:|`;
	const frTable = [
		header,
		rule,
		...fr.map((a) => tableLine(a, counts.areas.get(a))),
		tableLine("**FR total**", counts.kinds.FR, true),
	];
	const nfrTable = [
		header,
		rule,
		...nfr.map((a) => tableLine(a, counts.areas.get(a))),
		tableLine("**NFR total**", counts.kinds.NFR, true),
	];
	const priorityTable = [
		`| Priority | ${STATUSES.join(" | ")} | Total |`,
		rule,
		...PRIORITIES.map((p) => tableLine(p, counts.priorities[p])),
	];
	const tableStarts = [];
	for (let index = documented.start; index < documented.end; index += 1) {
		if (
			lines[index].startsWith("| Area |") ||
			lines[index].startsWith("| Priority |")
		)
			tableStarts.push(index);
	}
	const replacements = [frTable, nfrTable, priorityTable];
	if (tableStarts.length !== 3)
		return {
			text,
			findings: ["8.1 and 8.2 do not hold the three expected tables"],
		};
	for (let t = 2; t >= 0; t -= 1) {
		const from = tableStarts[t];
		let to = from;
		while (to < lines.length && lines[to].startsWith("|")) to += 1;
		lines.splice(from, to - from, ...replacements[t]);
	}
	for (let index = documented.start; index < lines.length; index += 1) {
		if (lines[index].startsWith("### 8.3 ")) break;
		const pieMatch = PIE_LINE.exec(lines[index]);
		if (pieMatch && STATUSES.includes(pieMatch[2])) {
			lines[index] =
				`${pieMatch[1]}"${pieMatch[2]}" : ${counts.all[pieMatch[2]]}`;
		}
		const titleMatch = PIE_TITLE.exec(lines[index]);
		if (titleMatch && date) lines[index] = `${titleMatch[1]}${date}`;
	}
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	return { text: lines.join(eol), findings: [] };
}

const SAMPLE = `# Requirements

### 3.1 TEN — Tenancy

| ID | Requirement | Source | Acceptance criterion | Priority | Status | Verified by |
|---|---|---|---|---|---|---|
| FR-TEN-01 | One. | P1 | a | Must | verified locally | \`pgtap:01\` |
| FR-TEN-02 | Two, with a pipe-free text. | P1 | b | Should | built | \`pgtap:02\` |
| FR-CON-01 | Three. | P2 | c | Must | planned | planned |

### 4.1 SEC — Security

| ID | Requirement | Source | Acceptance criterion | Priority | Status | Verified by |
|---|---|---|---|---|---|---|
| NFR-SEC-01 | Four. | P2 | d | Could | waits for owner | owner check |

## 8. Traceability summary

### 8.1 Counts by area and status

\`\`\`mermaid
pie showData
    title Requirements by status on 2026-01-01
    "verified locally" : 1
    "built" : 1
    "in build" : 0
    "designed" : 0
    "planned" : 1
    "waits for owner" : 1
\`\`\`

| Area | verified locally | built | in build | designed | planned | waits for owner | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| FR-TEN | 1 | 1 | – | – | – | – | 2 |
| FR-CON | – | – | – | – | 1 | – | 1 |
| **FR total** | **1** | **1** | – | – | **1** | – | **3** |

| Area | verified locally | built | in build | designed | planned | waits for owner | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| NFR-SEC | – | – | – | – | – | 1 | 1 |
| **NFR total** | – | – | – | – | – | **1** | **1** |

### 8.2 Counts by priority and status

| Priority | verified locally | built | in build | designed | planned | waits for owner | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| Must | 1 | – | – | – | 1 | – | 2 |
| Should | – | 1 | – | – | – | – | 1 |
| Could | – | – | – | – | – | 1 | 1 |

### 8.3 Roadmap phases to requirements

| FR-TEN-09 | not a requirement row: it is past section 4 | x | y | Must | nonsense | z |
`;

function selfTest() {
	const failures = [];
	const expectFindings = (name, text, pattern) => {
		const { findings } = compare(text);
		if (pattern === null) {
			if (findings.length > 0)
				failures.push(
					`${name}: expected no finding, got ${findings.join("; ")}`,
				);
			return;
		}
		if (!findings.some((finding) => pattern.test(finding))) {
			failures.push(
				`${name}: expected a finding matching ${pattern}, got ${findings.length === 0 ? "none" : findings.join("; ")}`,
			);
		}
	};
	expectFindings("the sample agrees with itself", SAMPLE, null);
	expectFindings(
		"a status changed in a row without its count",
		SAMPLE.replace("| Should | built |", "| Should | verified locally |"),
		/FR-TEN, verified locally says 1, the requirement rows give 2/,
	);
	expectFindings(
		"the FR total follows the row",
		SAMPLE.replace("| Should | built |", "| Should | verified locally |"),
		/FR total, built says 1, the requirement rows give 0/,
	);
	expectFindings(
		"the priority table follows the row",
		SAMPLE.replace("| Should | built |", "| Should | verified locally |"),
		/Should, verified locally says 0, the requirement rows give 1/,
	);
	expectFindings(
		"the pie chart follows the row",
		SAMPLE.replace("| Should | built |", "| Should | verified locally |"),
		/pie chart .*"verified locally" says 1, the requirement rows give 2/,
	);
	expectFindings(
		"a count changed without a row",
		SAMPLE.replace(
			"| FR-CON | – | – | – | – | 1 | – | 1 |",
			"| FR-CON | – | – | – | – | 2 | – | 2 |",
		),
		/FR-CON, planned says 2, the requirement rows give 1/,
	);
	expectFindings(
		"a new requirement row without its area",
		SAMPLE.replace(
			"| FR-CON-01 |",
			"| FR-CON-02 | Five. | P2 | e | Must | planned | planned |\n| FR-CON-01 |",
		).replace(
			"| FR-CON-02 | Five. | P2 | e | Must | planned | planned |\n",
			"| FR-OPS-01 | Five. | P2 | e | Must | planned | planned |\n",
		),
		/no row "FR-OPS"/,
	);
	expectFindings(
		"an unknown status",
		SAMPLE.replace(
			"| Must | planned | planned |",
			"| Must | almost done | planned |",
		),
		/FR-CON-01 has the unknown status "almost done"/,
	);
	expectFindings(
		"an unknown priority",
		SAMPLE.replace(
			"| Could | waits for owner |",
			"| Maybe | waits for owner |",
		),
		/NFR-SEC-01 has the unknown priority "Maybe"/,
	);
	expectFindings(
		"a duplicated ID",
		SAMPLE.replace("| FR-TEN-02 |", "| FR-TEN-01 |"),
		/FR-TEN-01 has more than one row/,
	);
	expectFindings(
		"a table row with no requirement behind it",
		SAMPLE.replace(
			"| FR-CON | – | – | – | – | 1 | – | 1 |",
			"| FR-CON | – | – | – | – | 1 | – | 1 |\n| FR-XYZ | – | – | – | – | – | – | 0 |",
		),
		/the row "FR-XYZ" matches no requirement row/,
	);
	expectFindings(
		"a cell that is not a count",
		SAMPLE.replace("| FR-TEN | 1 | 1 |", "| FR-TEN | one | 1 |"),
		/FR-TEN, verified locally says something that is not a count/,
	);
	expectFindings(
		"a document without section 8",
		SAMPLE.slice(0, SAMPLE.indexOf("## 8.")),
		/were not found/,
	);
	const drifted = SAMPLE.replace(
		"| Should | built |",
		"| Should | verified locally |",
	);
	const rewritten = rewrite(drifted, "2026-12-03");
	if (rewritten.findings.length > 0)
		failures.push(`rewrite: ${rewritten.findings.join("; ")}`);
	expectFindings(
		"a rewritten document agrees with its rows",
		rewritten.text,
		null,
	);
	if (!rewritten.text.includes("title Requirements by status on 2026-12-03")) {
		failures.push("rewrite: the pie chart's date was not set");
	}
	if (!rewritten.text.includes("| FR-TEN-09 | not a requirement row")) {
		failures.push("rewrite: text after section 8.2 was lost");
	}
	if (failures.length > 0) {
		for (const failure of failures) console.error(`self-test: ${failure}`);
		process.exit(1);
	}
	console.log("check-requirements self-test: all checks passed");
}

function main(argv) {
	if (argv.includes("--self-test")) {
		selfTest();
		return;
	}
	const path = fileURLToPath(
		new URL("../docs/requirements.md", import.meta.url),
	);
	const text = readFileSync(path, "utf8");
	if (argv.includes("--write")) {
		const date = new Date().toISOString().slice(0, 10);
		const result = rewrite(text, date);
		for (const finding of result.findings)
			console.error(`docs/requirements.md: ${finding}`);
		if (result.findings.length > 0) process.exit(1);
		writeFileSync(path, result.text);
		console.log(
			"check-requirements: sections 8.1 and 8.2 rewritten from the requirement rows",
		);
		return;
	}
	const { rows, findings } = compare(text);
	for (const finding of findings)
		console.error(`docs/requirements.md: ${finding}`);
	if (findings.length > 0) {
		console.error(
			`check-requirements: ${findings.length} difference(s); run with --write to recount`,
		);
		process.exit(1);
	}
	console.log(
		`check-requirements: ${rows.length} requirement rows agree with sections 8.1 and 8.2`,
	);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main(process.argv.slice(2));
}
