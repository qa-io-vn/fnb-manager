import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// node scripts/check-public-safe.mjs [--require-lists]
//
// The real names live only in the ignored docs/private/forbidden-terms.txt (whole words) and identifiers.txt
// (substrings). Without them the scan still runs its pattern rules but checks no real name, and says so; with
// --require-lists (the local gate, scripts/verify.sh) a missing or empty list fails the scan, so a checkout without
// the private lists cannot report a vacuous pass. CI has no private lists and runs without the flag.
const usage = "usage: node scripts/check-public-safe.mjs [--require-lists]";
const argv = process.argv.slice(2);
if (argv.some((argument) => argument !== "--require-lists")) {
	console.error(usage);
	process.exit(2);
}
const requireLists = argv.includes("--require-lists");

const repoRoot = process.cwd();
const ignoredPrefixes = [
	"node_modules/",
	"dist/",
	"docs/private/",
	".playwright-mcp/",
	"supabase/.temp/",
	"supabase/.branches/",
	"pnpm-lock.yaml",
	"scripts/check-public-safe.mjs",
];
const binaryExtensions = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".ico",
	".pdf",
	".woff",
	".woff2",
	".ttf",
	".zip",
	".gz",
]);
const maxFileBytes = 2_000_000;

const allowedEmailDomains = [
	"example.com",
	"example.org",
	"users.noreply.github.com",
	"email.com",
];
const syntheticUuidPattern = /^([0-9a-f])\1{7}-/i;
const syntheticHexKeyPatterns = [
	/^([0-9a-f])\1{31}$/i,
	/^(0123456789abcdef){2}$/i,
];

const rules = [
	{
		name: "email address",
		pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
		isAllowed: (match) =>
			allowedEmailDomains.some((domain) =>
				match.toLowerCase().endsWith(`@${domain}`),
			),
	},
	{
		name: "uuid",
		pattern:
			/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
		isAllowed: (match) =>
			syntheticUuidPattern.test(match) || /^0{8}-/.test(match),
	},
	{
		name: "jwt",
		pattern: /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/g,
		isAllowed: () => false,
	},
	{
		name: "secret key prefix",
		pattern:
			/\b(sb_secret_[A-Za-z0-9_-]{10,}|sk_(live|test)_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b/g,
		isAllowed: () => false,
	},
	{
		name: "32-hex app key",
		pattern: /\b[0-9a-f]{32}\b/gi,
		isAllowed: (match) =>
			syntheticHexKeyPatterns.some((pattern) => pattern.test(match)),
	},
	{
		name: "vietnamese phone number",
		pattern: /\+84\d{9,10}\b/g,
		isAllowed: () => false,
	},
];

const privateIdentifierFile = join(repoRoot, "docs/private/identifiers.txt");
const privateIdentifiers = existsSync(privateIdentifierFile)
	? readFileSync(privateIdentifierFile, "utf8")
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.length >= 4)
	: [];

const forbiddenTermsFile = join(repoRoot, "docs/private/forbidden-terms.txt");
const forbiddenTerms = existsSync(forbiddenTermsFile)
	? readFileSync(forbiddenTermsFile, "utf8")
			.split("\n")
			.map((line) => line.trim().normalize("NFC"))
			.filter((line) => line.length >= 2)
			.map(
				(term) =>
					new RegExp(
						`(?<![\\p{L}\\p{N}_])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`,
						"iu",
					),
			)
	: [];

function forbiddenTermIn(text) {
	const normalized = text.normalize("NFC");
	return forbiddenTerms.some((pattern) => pattern.test(normalized));
}

function trackedFiles() {
	try {
		const output = execFileSync(
			"git",
			["ls-files", "--cached", "--others", "--exclude-standard"],
			{ cwd: repoRoot, encoding: "utf8" },
		);
		return output.split("\n").filter(Boolean);
	} catch {
		return [];
	}
}

function isIgnored(file) {
	return ignoredPrefixes.some(
		(prefix) => file === prefix || file.startsWith(prefix),
	);
}

function isScannable(file) {
	const absolute = join(repoRoot, file);
	if (!existsSync(absolute)) return false;
	const stats = statSync(absolute);
	if (!stats.isFile() || stats.size > maxFileBytes) return false;
	const dot = file.lastIndexOf(".");
	const extension = dot >= 0 ? file.slice(dot).toLowerCase() : "";
	return !binaryExtensions.has(extension);
}

// A brand's own webOrdering file may be tracked for its modes and its store codes (config/web-ordering/<brand>.json,
// which .github/workflows/order-web.yml reads), but never with the shop's contact: a phone number, a Zalo chat and a
// website name the shop, and the pattern rules above cannot tell a national number or a domain from any other text.
// The synthetic example and the test fixtures live elsewhere (apps/order-web/) and are not judged by this rule.
const webOrderingFile = /^config\/web-ordering\/[^/]+\.json$/;

function carriesShopContact(content) {
	try {
		const value = JSON.parse(content);
		const section = value?.webOrdering ?? value;
		const contact = section?.contact;
		if (contact === undefined || contact === null) return false;
		if (typeof contact !== "object") return true;
		return Object.values(contact).some((entry) => entry !== null);
	} catch {
		// not readable as JSON: the word alone decides
		return content.includes('"contact"');
	}
}

const findings = [];
for (const [position, file] of trackedFiles().entries()) {
	if (isIgnored(file)) continue;
	const shown = forbiddenTermIn(file)
		? `(git ls-files entry ${position + 1}, path withheld)`
		: relative(repoRoot, join(repoRoot, file));
	if (shown !== relative(repoRoot, join(repoRoot, file))) {
		findings.push({
			shown,
			line: 0,
			rule: "forbidden term in path",
			sample: null,
		});
	}
	if (!isScannable(file)) continue;
	const content = readFileSync(join(repoRoot, file), "utf8");
	if (webOrderingFile.test(file) && carriesShopContact(content)) {
		findings.push({
			shown,
			line: 0,
			rule: "shop contact in a tracked webOrdering file",
			sample: null,
		});
	}
	const lines = content.split("\n");
	lines.forEach((line, index) => {
		for (const rule of rules) {
			for (const match of line.matchAll(rule.pattern)) {
				if (!rule.isAllowed(match[0], file)) {
					findings.push({
						shown,
						line: index + 1,
						rule: rule.name,
						sample: match[0].slice(0, 12),
					});
				}
			}
		}
		if (forbiddenTermIn(line)) {
			findings.push({
				shown,
				line: index + 1,
				rule: "forbidden term",
				sample: null,
			});
		}
		for (const identifier of privateIdentifiers) {
			if (line.toLowerCase().includes(identifier.toLowerCase())) {
				findings.push({
					shown,
					line: index + 1,
					rule: "private identifier",
					sample: identifier.slice(0, 4),
				});
			}
		}
	});
}

// Counts and file names only, never a term.
const missingLists = [
	...(forbiddenTerms.length === 0 ? ["forbidden-terms.txt"] : []),
	...(privateIdentifiers.length === 0 ? ["identifiers.txt"] : []),
];
if (missingLists.length === 0) {
	console.log(
		`public-safe scan: ${forbiddenTerms.length} forbidden term(s) and ${privateIdentifiers.length} private identifier(s) checked`,
	);
} else {
	console.log(
		`public-safe scan: ${requireLists ? "error" : "warning"}: docs/private/${missingLists.join(" and docs/private/")} missing or empty, so no real name from ${missingLists.length === 1 ? "it" : "them"} was checked`,
	);
}
const listsFail = requireLists && missingLists.length > 0;

if (findings.length === 0) {
	console.log("public-safe scan: no findings");
	process.exit(listsFail ? 1 : 0);
}

for (const finding of findings) {
	console.log(
		`${finding.shown}:${finding.line} ${finding.rule}${finding.sample === null ? "" : ` (${finding.sample}…)`}`,
	);
}
console.log(`public-safe scan: ${findings.length} finding(s)`);
process.exit(1);
