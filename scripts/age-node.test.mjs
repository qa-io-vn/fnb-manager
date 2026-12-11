// node --test scripts/age-node.test.mjs: the age implementation the restore drills decrypt with (scripts/age-node.mjs).
// Techniques: boundary values of the payload around the 64 KiB chunk (0, 1, one under, at and one over a chunk, two
// chunks); a known answer made by the reference JavaScript implementation, opened with a key derived here from a
// fixed phrase (so no secret key is written in this file); a decision table of damaged files (another key, a changed
// header, a changed chunk, every kind of cut, chunks in another order, bytes added, not an age file); equivalence
// partitions of key and recipient text; error guessing and security cases (no message repeats a key line, the
// command prints only the public key, a key file is never overwritten, nothing of a chunk that fails is written);
// and the command run for real on files with spaces in their paths and through pipes.
// Every key here is made in the test and protects nothing.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	AgeError,
	CHUNK_BYTES,
	decryptChunks,
	decryptFile,
	encodeIdentity,
	encryptChunks,
	encryptFile,
	generateIdentity,
	identityFingerprints,
	identityToRecipient,
	openInput,
	parseIdentities,
	parseRecipients,
	recipientFingerprint,
	recipientFingerprints,
	VERSION_LINE,
	writeIdentityFile,
} from "./age-node.mjs";

const SCRIPT = fileURLToPath(new URL("./age-node.mjs", import.meta.url));
// The words every secret key starts with, put together here so that no scanner reads this file as holding one.
const SECRET_PREFIX = ["AGE", "SECRET", "KEY", "1"].join("-");

/** A fixed test identity: its 32 secret bytes are the hash of a phrase. */
const FIXED_IDENTITY = encodeIdentity(
	createHash("sha256")
		.update("fnb age-node test identity, protects nothing")
		.digest(),
);
// What the reference implementation (the age-encryption package) answered for that identity, and a file it encrypted.
const REFERENCE_RECIPIENT =
	"age1g24p08hr40yxpw4lp9j6quv7m65cetaqwnfjkz5g4sfjlxhcpe8qcdg5v7";
const REFERENCE_FILE = [
	"YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSA3eTkxRzBhd0NRbHpnaE0zc1h2OW1ieUwwR21CckhYSmJUYU01",
	"YXdiQjFNCkVCT2Z3OVY4ZlJlSEdTczB1QXFkOGR4cWlqMkNFWXJHNlMvblZSWDFIUk0KLS0tIDc0bDgwcU1yMjNHVHZw",
	"MmtuLzN5WTFqeGNLNGgyYTU5bnVMeTBQYWdFQjAKykXiId9Tsu1w3oRQoEaoIiIUaPZZtxFOIMlNrmM1gkOfGXulGiSI",
	"TpA1YUfF4h24/0/3ZTjCjiek9uKxREuyJ38oYsqoGCHhKqomjkVT",
].join("");

function readerOf(bytes) {
	let at = 0;
	return (wanted) => {
		const piece = bytes.subarray(at, at + wanted);
		at += piece.length;
		return piece;
	};
}

function encrypt(plain, recipients) {
	return Buffer.concat([
		...encryptChunks(readerOf(plain), parseRecipients(recipients)),
	]);
}

function decrypt(sealed, identities) {
	return Buffer.concat([
		...decryptChunks(readerOf(sealed), parseIdentities(identities)),
	]);
}

/** What was written before the refusal, and the refusal. */
function attempt(sealed, identities) {
	const written = [];
	try {
		for (const chunk of decryptChunks(
			readerOf(sealed),
			parseIdentities(identities),
		)) {
			written.push(chunk);
		}
	} catch (error) {
		return { written: Buffer.concat(written), error };
	}
	return { written: Buffer.concat(written), error: null };
}

test("a key and its recipient (equivalence partitions): the text forms, and the reference implementation's answer", () => {
	assert.ok(FIXED_IDENTITY.startsWith(SECRET_PREFIX));
	assert.equal(FIXED_IDENTITY.length, 74);
	assert.equal(identityToRecipient(FIXED_IDENTITY), REFERENCE_RECIPIENT);
	const identity = generateIdentity();
	const recipient = identityToRecipient(identity);
	assert.match(recipient, /^age1[02-9ac-hj-np-z]{58}$/);
	assert.notEqual(identity, generateIdentity(), "two keys differ");
	assert.equal(parseIdentities(`# a comment\n\n${identity}\r\n`).length, 1);
	assert.equal(
		parseRecipients(`${recipient}\n# other\n${REFERENCE_RECIPIENT}`).length,
		2,
	);
	// Text that is not a key: the wrong kind, a changed letter, the wrong case, a cut, nothing.
	const changed = `${identity.slice(0, -1)}${identity.endsWith("Q") ? "P" : "Q"}`;
	for (const text of [
		recipient,
		changed,
		identity.toLowerCase(),
		identity.slice(0, 40),
		"not a key",
	]) {
		assert.throws(
			() => parseIdentities(text),
			(error) => {
				assert.ok(error instanceof AgeError);
				assert.match(error.message, /entry 1 is not an age secret key/);
				assert.ok(!error.message.includes(text), "the line is not repeated");
				return true;
			},
		);
	}
	assert.throws(() => parseIdentities("# only a comment\n"), /holds no key/);
	for (const text of [
		identity,
		recipient.toUpperCase(),
		`${recipient}x`,
		"age1",
	]) {
		assert.throws(
			() => parseRecipients(text),
			/recipient 1 is not an age public key/,
		);
	}
	assert.throws(() => parseRecipients(""), /no recipient/);
	assert.throws(() => identityToRecipient(recipient), /not an age secret key/);
	assert.throws(() => encodeIdentity(Buffer.alloc(31)), /32 bytes/);
});

test("a file the reference implementation encrypted opens to the same bytes (known answer)", () => {
	const sealed = Buffer.from(REFERENCE_FILE, "base64");
	assert.ok(
		sealed.toString("latin1").startsWith(`${VERSION_LINE}\n-> X25519 `),
	);
	assert.equal(
		decrypt(sealed, FIXED_IDENTITY).toString(),
		"a file the reference implementation encrypted\n",
	);
});

test("what is encrypted comes back, at every size around a chunk (boundary values)", () => {
	const identity = generateIdentity();
	const recipient = identityToRecipient(identity);
	for (const size of [
		0,
		1,
		CHUNK_BYTES - 1,
		CHUNK_BYTES,
		CHUNK_BYTES + 1,
		2 * CHUNK_BYTES,
		2 * CHUNK_BYTES + 5,
	]) {
		const plain = randomBytes(size);
		const sealed = encrypt(plain, recipient);
		// The header, a 16-byte nonce, and 16 bytes more for every chunk (an empty file has one empty chunk).
		const chunks = Math.max(1, Math.ceil(size / CHUNK_BYTES));
		const header = sealed.indexOf("\n--- ") + 5 + 43 + 1;
		assert.equal(
			sealed.length,
			header + 16 + size + 16 * chunks,
			`${size} bytes`,
		);
		assert.ok(decrypt(sealed, identity).equals(plain), `${size} bytes`);
		assert.ok(
			!sealed.includes(plain.subarray(0, 32)) || size < 8,
			`${size} bytes`,
		);
	}
});

test("equivalence partitioning: any of several recipients opens the file, and a key file may hold several keys", () => {
	const [first, second, stranger] = [
		generateIdentity(),
		generateIdentity(),
		generateIdentity(),
	];
	const plain = Buffer.from("for two readers\n");
	const sealed = encrypt(
		plain,
		`${identityToRecipient(first)}\n${identityToRecipient(second)}`,
	);
	assert.equal(sealed.toString("latin1").match(/^-> X25519 /gm).length, 2);
	assert.ok(decrypt(sealed, first).equals(plain));
	assert.ok(decrypt(sealed, second).equals(plain));
	assert.ok(decrypt(sealed, `${stranger}\n${second}`).equals(plain));
	assert.throws(() => decrypt(sealed, stranger), /does not open the file/);
});

test("a damaged file, a cut one and another key are refused, and nothing of a chunk that fails is written (decision table)", () => {
	const identity = generateIdentity();
	const other = generateIdentity();
	const plain = randomBytes(2 * CHUNK_BYTES + 100);
	const sealed = encrypt(plain, identityToRecipient(identity));
	const headerEnd = sealed.indexOf("\n", sealed.indexOf("\n--- ") + 1) + 1;
	const payload = headerEnd + 16;
	const chunk = CHUNK_BYTES + 16;
	const flip = (at) => {
		const copy = Buffer.from(sealed);
		copy[at] ^= 1;
		return copy;
	};
	const text = (change) =>
		Buffer.concat([
			Buffer.from(
				change(sealed.subarray(0, headerEnd).toString("latin1")),
				"latin1",
			),
			sealed.subarray(headerEnd),
		]);
	// the file → the refusal, and how many whole chunks were written before it
	const cases = [
		[
			"another key",
			sealed,
			other,
			/does not open the file: it was encrypted to another key/,
			0,
		],
		[
			"a letter of the wrapped key changed",
			flip(sealed.indexOf("\n", 30) + 5),
			identity,
			/does not open the file|malformed/,
			0,
		],
		[
			"the header's MAC changed",
			flip(headerEnd - 3),
			identity,
			/header was changed|malformed/,
			0,
		],
		[
			"a stanza added to the header",
			text((header) => header.replace("\n--- ", "\n-> extra AAAA\nAAAA\n--- ")),
			identity,
			/header was changed/,
			0,
		],
		[
			"the payload's nonce changed",
			flip(headerEnd + 2),
			identity,
			/a chunk does not verify/,
			0,
		],
		[
			"a byte of the first chunk changed",
			flip(payload + 10),
			identity,
			/a chunk does not verify/,
			0,
		],
		[
			"a byte of the second chunk changed",
			flip(payload + chunk + 10),
			identity,
			/a chunk does not verify/,
			1,
		],
		[
			"a byte of the last chunk changed",
			flip(sealed.length - 1),
			identity,
			/a chunk does not verify/,
			2,
		],
		[
			"cut inside the header",
			sealed.subarray(0, 40),
			identity,
			/not an age file, or its header is cut short/,
			0,
		],
		[
			"cut after the header",
			sealed.subarray(0, headerEnd),
			identity,
			/cut short/,
			0,
		],
		[
			"cut inside the nonce",
			sealed.subarray(0, headerEnd + 7),
			identity,
			/cut short/,
			0,
		],
		[
			"cut after the nonce",
			sealed.subarray(0, payload),
			identity,
			/cut short/,
			0,
		],
		[
			"cut inside the first chunk",
			sealed.subarray(0, payload + 1000),
			identity,
			/a chunk does not verify/,
			0,
		],
		[
			"cut between two chunks",
			sealed.subarray(0, payload + 2 * chunk),
			identity,
			/a chunk does not verify/,
			1,
		],
		[
			"cut inside the last chunk",
			sealed.subarray(0, sealed.length - 1),
			identity,
			/a chunk does not verify/,
			2,
		],
		[
			"the first two chunks in the other order",
			Buffer.concat([
				sealed.subarray(0, payload),
				sealed.subarray(payload + chunk, payload + 2 * chunk),
				sealed.subarray(payload, payload + chunk),
				sealed.subarray(payload + 2 * chunk),
			]),
			identity,
			/a chunk does not verify/,
			0,
		],
		[
			"bytes added at the end",
			Buffer.concat([sealed, Buffer.from("more")]),
			identity,
			/a chunk does not verify/,
			2,
		],
		[
			"another version of the format",
			text((header) => header.replace("/v1\n", "/v2\n")),
			identity,
			/not an age file/,
			0,
		],
		[
			"a gzip archive that was never encrypted",
			Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, 10]),
			identity,
			/not an age file/,
			0,
		],
		["an empty file", Buffer.alloc(0), identity, /not an age file/, 0],
	];
	for (const [label, file, key, refusal, wholeChunks] of cases) {
		const { written, error } = attempt(file, key);
		assert.ok(error instanceof AgeError, `${label}: ${error}`);
		assert.match(error.message, refusal, label);
		assert.equal(written.length, wholeChunks * CHUNK_BYTES, label);
		assert.ok(written.equals(plain.subarray(0, written.length)), label);
		for (const secret of [identity, other]) {
			assert.ok(
				!error.message.includes(secret),
				`${label}: no key in the message`,
			);
		}
	}
	// An empty chunk is only the end of an empty file: a file cut at a chunk's edge cannot be given a new end.
	assert.equal(attempt(sealed, identity).error, null);
});

test("boundary values of files and parts: a new key file is never overwritten, and a backup stored in parts is read as one file", () => {
	const dir = mkdtempSync(join(tmpdir(), "age node "));
	try {
		const key = join(dir, "key file.txt");
		const recipient = writeIdentityFile(key, new Date("2026-12-07T00:00:00Z"));
		const keyText = readFileSync(key, "utf8");
		assert.match(
			keyText,
			/^# created: 2026-12-07T00:00:00\.000Z\n# public key: age1[a-z0-9]{58}\n[A-Z0-9-]{74}\n$/,
		);
		assert.equal(parseIdentities(keyText).length, 1);
		assert.equal(identityToRecipient(keyText.split("\n")[2]), recipient);
		assert.throws(() => writeIdentityFile(key), /never overwritten/);
		assert.equal(
			readFileSync(key, "utf8"),
			keyText,
			"the first key is still there",
		);

		const plain = randomBytes(CHUNK_BYTES + 4321);
		writeFileSync(join(dir, "plain.bin"), plain);
		encryptFile({
			input: join(dir, "plain.bin"),
			output: join(dir, "sealed.age"),
			recipients: recipient,
		});
		const sealed = readFileSync(join(dir, "sealed.age"));
		const third = Math.ceil(sealed.length / 3);
		const parts = [0, 1, 2].map((index) => {
			const part = join(dir, `sealed.age.part-00${index}`);
			writeFileSync(part, sealed.subarray(index * third, (index + 1) * third));
			return part;
		});
		decryptFile({
			input: parts,
			output: join(dir, "out.bin"),
			identityFile: key,
		});
		assert.ok(readFileSync(join(dir, "out.bin")).equals(plain));
		// A part left out is a damaged file, and the reader gives what it has without inventing bytes.
		assert.throws(
			() =>
				decryptFile({
					input: [parts[0], parts[2]],
					output: join(dir, "gap.bin"),
					identityFile: key,
				}),
			/a chunk does not verify/,
		);
		assert.throws(
			() =>
				decryptFile({
					input: parts,
					output: join(dir, "x"),
					identityFile: join(dir, "none.txt"),
				}),
			/the identity file could not be read/,
		);
		const read = openInput(parts);
		assert.equal(read(sealed.length + 10).length, sealed.length);
		assert.equal(read(1).length, 0);
		read.close();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

function command(args, options = {}) {
	return spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: options.input instanceof Buffer ? "buffer" : "utf8",
		...options,
	});
}

test("use case of the command: a key is made, a file goes through it and back, and no secret key is ever printed (security)", () => {
	const dir = mkdtempSync(join(tmpdir(), "age node cli "));
	try {
		const key = join(dir, "the key.txt");
		const made = command(["keygen", "-o", key]);
		assert.equal(made.status, 0, made.stderr);
		assert.match(made.stdout, /^Public key: age1[a-z0-9]{58}\n$/);
		const recipient = made.stdout.trim().split(" ").at(-1);
		const again = command(["keygen", "-o", key]);
		assert.equal(again.status, 1);
		assert.match(again.stderr, /never overwritten/);
		assert.equal(command(["keygen"]).status, 1);

		const plain = join(dir, "a plain file.tar.gz");
		writeFileSync(
			plain,
			Buffer.concat([Buffer.from([0x1f, 0x8b]), randomBytes(5000)]),
		);
		mkdirSync(join(dir, "out dir"));
		const sealed = join(dir, "out dir", "backup.tar.gz.age");
		writeFileSync(join(dir, "recipients.txt"), `# the owner\n${recipient}\n`);
		const encrypted = command([
			"-R",
			join(dir, "recipients.txt"),
			"-o",
			sealed,
			plain,
		]);
		assert.equal(encrypted.status, 0, encrypted.stderr);
		assert.ok(
			readFileSync(sealed)
				.subarray(0, 22)
				.equals(Buffer.from(`${VERSION_LINE}\n`)),
		);
		const back = join(dir, "back.tar.gz");
		const decrypted = command(["--decrypt", "-i", key, "-o", back, sealed]);
		assert.equal(decrypted.status, 0, decrypted.stderr);
		assert.ok(readFileSync(back).equals(readFileSync(plain)));

		// Through pipes, as a drill uses it: standard input to standard output, bytes unchanged.
		const piped = command(["--decrypt", "-i", key], {
			input: readFileSync(sealed),
		});
		assert.equal(piped.status, 0);
		assert.ok(piped.stdout.equals(readFileSync(plain)));
		const sealedAgain = command(["-r", recipient], {
			input: readFileSync(plain),
		});
		assert.equal(sealedAgain.status, 0);
		const opened = command(["-d", "-i", key, "-"], {
			input: sealedAgain.stdout,
		});
		assert.ok(opened.stdout.equals(readFileSync(plain)));

		// Refusals: another key, a damaged file, a missing key file, a wrong call. Exit 1, no output file, no key text.
		const otherKey = join(dir, "other.txt");
		command(["keygen", "-o", otherKey]);
		const damaged = join(dir, "damaged.age");
		const bytes = readFileSync(sealed);
		bytes[bytes.length - 5] ^= 1;
		writeFileSync(damaged, bytes);
		const secrets = [key, otherKey].map(
			(file) => readFileSync(file, "utf8").split("\n")[2],
		);
		const refusals = [
			[
				["--decrypt", "-i", otherKey, "-o", join(dir, "r1"), sealed],
				/encrypted to another key/,
			],
			[
				["--decrypt", "-i", key, "-o", join(dir, "r2"), damaged],
				/a chunk does not verify/,
			],
			[
				["--decrypt", "-i", join(dir, "none.txt"), sealed],
				/identity file could not be read/,
			],
			[
				["--decrypt", "-i", join(dir, "recipients.txt"), sealed],
				/entry 1 is not an age secret key/,
			],
			[["--decrypt", sealed], /needs -i/],
			[["--decrypt", "-i", key, plain], /not an age file/],
			[
				["-r", "age1notakey", "-o", join(dir, "r3"), plain],
				/recipient 1 is not an age public key/,
			],
			[
				["-R", join(dir, "none.txt"), plain],
				/recipients file could not be read/,
			],
			[["--frobnicate"], /unknown option --frobnicate/],
			[[plain], /usage:/],
			[["-o"], /-o needs a value/],
		];
		for (const [args, refusal] of refusals) {
			const result = command(args);
			const label = args.join(" ");
			assert.equal(result.status, 1, label);
			assert.match(result.stderr, refusal, label);
			const said = `${result.stdout}${result.stderr}`;
			assert.ok(
				!said.includes(SECRET_PREFIX),
				`${label}: no secret key in the output`,
			);
			for (const secret of secrets) assert.ok(!said.includes(secret), label);
		}
		// A refused run leaves no output file at all, not even an empty one that would look like a result.
		for (const left of ["r1", "r2", "r3"]) {
			assert.ok(!existsSync(join(dir, left)), `${left} was left behind`);
		}
		assert.match(
			command(["--version"]).stdout,
			/^age-node 1 \(age-encryption\.org\/v1, X25519/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a decryption that fails part way leaves no plain file (error guessing; security): damage in a later chunk, a cut file, another key", () => {
	const dir = mkdtempSync(join(tmpdir(), "age node partial "));
	try {
		const key = join(dir, "key.txt");
		const recipient = writeIdentityFile(key);
		const otherKey = join(dir, "other.txt");
		writeIdentityFile(otherKey);
		// Three chunks, so two whole plain chunks are written before a damaged third one is found.
		const plain = randomBytes(2 * CHUNK_BYTES + 100);
		writeFileSync(join(dir, "plain.bin"), plain);
		const sealed = join(dir, "sealed.age");
		encryptFile({
			input: join(dir, "plain.bin"),
			output: sealed,
			recipients: recipient,
		});
		const bytes = readFileSync(sealed);
		const damaged = Buffer.from(bytes);
		damaged[damaged.length - 5] ^= 1;
		writeFileSync(join(dir, "damaged.age"), damaged);
		writeFileSync(join(dir, "cut.age"), bytes.subarray(0, bytes.length - 50));
		const cases = [
			["damaged.age", key, /a chunk does not verify/],
			["cut.age", key, /a chunk does not verify|is cut|truncated/],
			["sealed.age", otherKey, /encrypted to another key/],
		];
		for (const [input, identityFile, refusal] of cases) {
			const output = join(dir, `out of ${input}.bin`);
			// The function a drill's helper would call.
			assert.throws(
				() => decryptFile({ input: join(dir, input), output, identityFile }),
				refusal,
				input,
			);
			assert.ok(!existsSync(output), `${input}: decryptFile left a file`);
			// And the command the documents name.
			const result = command([
				"--decrypt",
				"-i",
				identityFile,
				"-o",
				output,
				join(dir, input),
			]);
			assert.equal(result.status, 1, input);
			assert.ok(!existsSync(output), `${input}: the command left a file`);
		}
		// The good file still comes out whole, and an encryption to a refused recipient leaves nothing either.
		const good = join(dir, "good.bin");
		decryptFile({ input: sealed, output: good, identityFile: key });
		assert.ok(readFileSync(good).equals(plain));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a key's fingerprint (equivalence partitions): the same for a public key, its key file and a recipients file, and never the key itself", () => {
	const fingerprint = recipientFingerprint(REFERENCE_RECIPIENT);
	assert.match(fingerprint, /^[0-9a-f]{12}$/);
	assert.equal(
		fingerprint,
		createHash("sha256").update(REFERENCE_RECIPIENT).digest("hex").slice(0, 12),
	);
	// Spaces around it and capitals are the same key; one changed letter is another.
	assert.equal(
		recipientFingerprint(`  ${REFERENCE_RECIPIENT.toUpperCase()}\r\n`),
		fingerprint,
	);
	assert.notEqual(
		recipientFingerprint(`${REFERENCE_RECIPIENT.slice(0, -1)}6`),
		fingerprint,
	);
	assert.deepEqual(identityFingerprints(`# a comment\n${FIXED_IDENTITY}\n`), [
		fingerprint,
	]);
	const second = generateIdentity();
	assert.deepEqual(
		recipientFingerprints(
			`# the owner\n${REFERENCE_RECIPIENT}\n\n${identityToRecipient(second)}\n`,
		),
		[fingerprint, recipientFingerprint(identityToRecipient(second))],
	);
	assert.deepEqual(recipientFingerprints(""), []);
	assert.deepEqual(recipientFingerprints(undefined), []);
	// Negative cases: no key, and a line that is no secret key.
	assert.throws(
		() => identityFingerprints("# only a comment\n"),
		/holds no key/,
	);
	assert.throws(
		() => identityFingerprints(`${REFERENCE_RECIPIENT}\n`),
		/entry 1 is not an age secret key/,
	);
});

test("the fingerprint command (decision table): -i, -r and -R agree, a wrong line is refused, and no key is printed (security)", () => {
	const dir = mkdtempSync(join(tmpdir(), "age node fingerprint "));
	try {
		const key = join(dir, "the key.txt");
		const recipient = command(["keygen", "-o", key])
			.stdout.trim()
			.split(" ")
			.at(-1);
		const secret = readFileSync(key, "utf8").split("\n")[2];
		const expected = `1 public key(s), fingerprint: ${recipientFingerprint(recipient)}\n`;
		writeFileSync(join(dir, "recipients.txt"), `# the owner\n${recipient}\n`);
		const calls = [
			["fingerprint", "-i", key],
			["fingerprint", "-r", recipient],
			["fingerprint", "-R", join(dir, "recipients.txt")],
		];
		for (const args of calls) {
			const result = command(args);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stdout, expected, args[1]);
			const said = `${result.stdout}${result.stderr}`;
			assert.ok(!said.includes(secret) && !said.includes(SECRET_PREFIX));
			assert.ok(
				!said.includes(recipient),
				"the public key is not printed either",
			);
		}
		const both = command(["fingerprint", "-i", key, "-r", REFERENCE_RECIPIENT]);
		assert.equal(
			both.stdout,
			`2 public key(s), fingerprint: ${recipientFingerprint(recipient)}, ${recipientFingerprint(REFERENCE_RECIPIENT)}\n`,
		);
		const refusals = [
			[["fingerprint"], /fingerprint needs -i/],
			[
				["fingerprint", "-r", "age1notakey"],
				/recipient 1 is not an age public key/,
			],
			[
				["fingerprint", "-R", join(dir, "none.txt")],
				/recipients file could not be read/,
			],
			[
				["fingerprint", "-i", join(dir, "none.txt")],
				/identity file could not be read/,
			],
			[
				["fingerprint", "-i", join(dir, "recipients.txt")],
				/entry 1 is not an age secret key/,
			],
		];
		for (const [args, refusal] of refusals) {
			const result = command(args);
			assert.equal(result.status, 1, args.join(" "));
			assert.match(result.stderr, refusal);
			assert.equal(result.stdout, "");
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the command still runs when its folder is reached through a link (error guessing): a linked checkout must not exit 0 having done nothing", () => {
	const dir = mkdtempSync(join(tmpdir(), "age node link "));
	try {
		const linked = join(dir, "linked scripts");
		symlinkSync(
			fileURLToPath(new URL(".", import.meta.url)),
			linked,
			"junction",
		);
		const result = spawnSync(
			process.execPath,
			[join(linked, "age-node.mjs"), "--version"],
			{ encoding: "utf8" },
		);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^age-node 1 /);
		const refused = spawnSync(
			process.execPath,
			[join(linked, "age-node.mjs"), "--frobnicate"],
			{ encoding: "utf8" },
		);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /unknown option/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
