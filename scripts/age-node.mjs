#!/usr/bin/env node
// age files (age-encryption.org/v1, X25519 recipients) with Node's own crypto, for a machine that has no `age`
// program: the restore drills decrypt a backup with it by default, and the tests make throwaway keys and encrypted
// fixtures with it. The weekly backup itself is encrypted by the real `age` on the runner (backup.yml).
//
//   node scripts/age-node.mjs --decrypt -i <identity file> [-o <output>] [<input>]
//   node scripts/age-node.mjs -r <age1…> | -R <recipients file> [-o <output>] [<input>]
//   node scripts/age-node.mjs keygen -o <new identity file>     writes the key file, prints the public key only
//   node scripts/age-node.mjs fingerprint -i <identity file> | -r <age1…> | -R <recipients file>
//                                                                the short fingerprint of each public key, as the
//                                                                backup's summary and manifest give it
//   node scripts/age-node.mjs --version
//
// Without <input> it reads standard input, without -o it writes standard output. It never prints a secret key, a
// file key or a line of an identity file: a message says what is wrong, not what was read. A file that was changed,
// cut short or encrypted to another key is refused; nothing of a chunk is written before that chunk is verified, and
// an output file is removed again when the run fails, so no part of a plain file stays behind.
//
// The format, as its specification gives it: a text header (one stanza per recipient holding the file key wrapped
// with X25519, HKDF-SHA256 and ChaCha20-Poly1305, then an HMAC-SHA256 over the header), a 16-byte nonce, and the
// payload in chunks of 64 KiB, each sealed with ChaCha20-Poly1305 under a counter nonce whose last byte marks the
// final chunk. Passphrase (scrypt), SSH and plugin recipients are not supported.

import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	createPrivateKey,
	createPublicKey,
	diffieHellman,
	generateKeyPairSync,
	hkdfSync,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import {
	closeSync,
	openSync,
	readFileSync,
	readSync,
	realpathSync,
	rmSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { fileURLToPath } from "node:url";

export const VERSION_LINE = "age-encryption.org/v1";
export const CHUNK_BYTES = 64 * 1024;
const TAG_BYTES = 16;
const FILE_KEY_BYTES = 16;
const HEADER_LIMIT = 64 * 1024;
const X25519_LABEL = "age-encryption.org/v1/X25519";
const RECIPIENT_PREFIX = "age";
const IDENTITY_PREFIX = "age-secret-key-";

export class AgeError extends Error {}

// ---- Bech32 (BIP 173, without its length limit, as age uses it) ----------------------------------------------------

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
	let check = 1;
	for (const value of values) {
		const top = check >>> 25;
		check = ((check & 0x1ffffff) << 5) ^ value;
		for (let bit = 0; bit < 5; bit += 1) {
			if ((top >>> bit) & 1) check ^= GENERATORS[bit];
		}
	}
	return check;
}

function prefixValues(prefix) {
	const codes = [...prefix].map((letter) => letter.charCodeAt(0));
	return [
		...codes.map((code) => code >> 5),
		0,
		...codes.map((code) => code & 31),
	];
}

function regroup(values, from, to, pad) {
	const out = [];
	let buffer = 0;
	let bits = 0;
	for (const value of values) {
		buffer = (buffer << from) | value;
		bits += from;
		while (bits >= to) {
			bits -= to;
			out.push((buffer >> bits) & ((1 << to) - 1));
		}
		buffer &= (1 << bits) - 1;
	}
	if (pad) {
		if (bits > 0) out.push((buffer << (to - bits)) & ((1 << to) - 1));
	} else if (bits >= from || buffer !== 0) {
		return null;
	}
	return out;
}

function bech32Encode(prefix, bytes) {
	const data = regroup([...bytes], 8, 5, true);
	const check =
		polymod([...prefixValues(prefix), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
	const checksum = Array.from(
		{ length: 6 },
		(_, index) => (check >> (5 * (5 - index))) & 31,
	);
	return `${prefix}1${[...data, ...checksum].map((value) => CHARSET[value]).join("")}`;
}

/** The prefix and bytes of a Bech32 string, or null when it is not one. */
function bech32Decode(text) {
	if (text !== text.toLowerCase() && text !== text.toUpperCase()) return null;
	const lower = text.toLowerCase();
	const split = lower.lastIndexOf("1");
	if (split < 1 || lower.length - split - 1 < 6) return null;
	const prefix = lower.slice(0, split);
	const values = [...lower.slice(split + 1)].map((letter) =>
		CHARSET.indexOf(letter),
	);
	if (values.includes(-1)) return null;
	if (polymod([...prefixValues(prefix), ...values]) !== 1) return null;
	const bytes = regroup(values.slice(0, -6), 5, 8, false);
	return bytes === null ? null : { prefix, bytes: Buffer.from(bytes) };
}

// ---- keys ------------------------------------------------------------------------------------------------------------

// The DER wrappers of a raw X25519 key (RFC 8410): the algorithm's identifier inside the PKCS #8 form of a private
// key and the SPKI form of a public one. They are constants of the format, not keys.
const X25519_ALGORITHM = "300506032b656e";
const PKCS8_X25519 = Buffer.from(
	`302e020100${X25519_ALGORITHM}04220420`,
	"hex",
);
const SPKI_X25519 = Buffer.from(`302a${X25519_ALGORITHM}032100`, "hex");

function privateKeyOf(secret) {
	return createPrivateKey({
		key: Buffer.concat([PKCS8_X25519, secret]),
		format: "der",
		type: "pkcs8",
	});
}

function publicKeyOf(point) {
	return createPublicKey({
		key: Buffer.concat([SPKI_X25519, point]),
		format: "der",
		type: "spki",
	});
}

function pointOf(publicKey) {
	return publicKey.export({ format: "der", type: "spki" }).subarray(-32);
}

/** The identity line (the secret key as text) of 32 secret bytes. */
export function encodeIdentity(secret) {
	if (!Buffer.isBuffer(secret) || secret.length !== 32) {
		throw new AgeError("a secret key is 32 bytes");
	}
	return bech32Encode(IDENTITY_PREFIX, secret).toUpperCase();
}

/** A new identity line. Keep it out of every log. */
export function generateIdentity() {
	return encodeIdentity(randomBytes(32));
}

function secretOf(identity) {
	const decoded = bech32Decode(identity);
	if (
		decoded === null ||
		decoded.prefix !== IDENTITY_PREFIX ||
		decoded.bytes.length !== 32 ||
		identity !== identity.toUpperCase()
	) {
		return null;
	}
	return decoded.bytes;
}

function recipientPointOf(recipient) {
	const decoded = bech32Decode(recipient);
	if (
		decoded === null ||
		decoded.prefix !== RECIPIENT_PREFIX ||
		decoded.bytes.length !== 32 ||
		recipient !== recipient.toLowerCase()
	) {
		return null;
	}
	return decoded.bytes;
}

/** The public recipient ("age1…") of an identity line. */
export function identityToRecipient(identity) {
	const secret = secretOf(identity);
	if (secret === null) throw new AgeError("that is not an age secret key");
	return bech32Encode(
		RECIPIENT_PREFIX,
		pointOf(createPublicKey(privateKeyOf(secret))),
	);
}

/**
 * The short fingerprint of a public key: the first 12 hex digits of the SHA-256 of its "age1…" line. A public key is
 * no secret, and neither is this; it lets a backup say which key it was encrypted to (an age file does not), so the
 * owner can compare it with the key file without trying to open anything.
 */
export function recipientFingerprint(recipient) {
	return createHash("sha256")
		.update(recipient.trim().toLowerCase())
		.digest("hex")
		.slice(0, 12);
}

/** The fingerprints of a recipients text (one public key per line; comments and empty lines are skipped). */
export function recipientFingerprints(text) {
	return meaningfulLines(`${text ?? ""}`).map(recipientFingerprint);
}

/** The fingerprints of the public keys that belong to an identity file's text. Never the keys themselves. */
export function identityFingerprints(text) {
	const lines = meaningfulLines(text);
	if (lines.length === 0) throw new AgeError("the identity file holds no key");
	return lines.map((line, index) => {
		if (secretOf(line) === null) {
			throw new AgeError(
				`the identity file's entry ${index + 1} is not an age secret key (X25519)`,
			);
		}
		return recipientFingerprint(identityToRecipient(line));
	});
}

function meaningfulLines(text) {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "" && !line.startsWith("#"));
}

/** The secret keys of an identity file's text. A line that is no key is refused without being repeated. */
export function parseIdentities(text) {
	const lines = meaningfulLines(text);
	if (lines.length === 0) throw new AgeError("the identity file holds no key");
	return lines.map((line, index) => {
		const secret = secretOf(line);
		if (secret === null) {
			throw new AgeError(
				`the identity file's entry ${index + 1} is not an age secret key (X25519)`,
			);
		}
		return secret;
	});
}

/** The public keys of a recipients file's text, or of one recipient. */
export function parseRecipients(text) {
	const lines = meaningfulLines(text);
	if (lines.length === 0) throw new AgeError("no recipient was given");
	return lines.map((line, index) => {
		const point = recipientPointOf(line);
		if (point === null) {
			throw new AgeError(
				`recipient ${index + 1} is not an age public key (age1…, X25519)`,
			);
		}
		return point;
	});
}

// ---- the sealed pieces -----------------------------------------------------------------------------------------------

function seal(key, nonce, plain) {
	const cipher = createCipheriv("chacha20-poly1305", key, nonce, {
		authTagLength: TAG_BYTES,
	});
	return Buffer.concat([
		cipher.update(plain),
		cipher.final(),
		cipher.getAuthTag(),
	]);
}

/** The plain bytes, or null when the tag does not fit the key and the bytes. */
function unseal(key, nonce, sealed) {
	if (sealed.length < TAG_BYTES) return null;
	const decipher = createDecipheriv("chacha20-poly1305", key, nonce, {
		authTagLength: TAG_BYTES,
	});
	decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
	try {
		return Buffer.concat([
			decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
			decipher.final(),
		]);
	} catch {
		return null;
	}
}

function derive(secret, salt, label) {
	return Buffer.from(hkdfSync("sha256", secret, salt, label, 32));
}

function base64(bytes) {
	return bytes.toString("base64").replace(/=+$/, "");
}

/** The bytes of unpadded canonical base64, or null. */
function fromBase64(text) {
	if (!/^[A-Za-z0-9+/]*$/.test(text)) return null;
	const bytes = Buffer.from(text, "base64");
	return base64(bytes) === text ? bytes : null;
}

function chunkNonce(counter, last) {
	const nonce = Buffer.alloc(12);
	nonce.writeBigUInt64BE(BigInt(counter), 3);
	nonce[11] = last ? 1 : 0;
	return nonce;
}

function headerMac(fileKey, header) {
	return createHmac("sha256", derive(fileKey, Buffer.alloc(0), "header"))
		.update(header)
		.digest();
}

function wrapFor(point, fileKey) {
	const ephemeral = generateKeyPairSync("x25519");
	const share = pointOf(ephemeral.publicKey);
	let shared;
	try {
		shared = diffieHellman({
			privateKey: ephemeral.privateKey,
			publicKey: publicKeyOf(point),
		});
	} catch {
		throw new AgeError("a recipient is not a usable X25519 public key");
	}
	const key = derive(shared, Buffer.concat([share, point]), X25519_LABEL);
	return `-> X25519 ${base64(share)}\n${base64(seal(key, Buffer.alloc(12), fileKey))}\n`;
}

/** The file key a stanza holds for this secret key, or null when the stanza is for somebody else. */
function unwrapWith(secret, stanza) {
	const share = fromBase64(stanza.args[1] ?? "");
	if (stanza.args.length !== 2 || share === null || share.length !== 32) {
		throw new AgeError("the header holds a malformed X25519 stanza");
	}
	if (stanza.body.length !== FILE_KEY_BYTES + TAG_BYTES) {
		throw new AgeError("the header holds a malformed X25519 stanza");
	}
	const privateKey = privateKeyOf(secret);
	let shared;
	try {
		shared = diffieHellman({ privateKey, publicKey: publicKeyOf(share) });
	} catch {
		return null;
	}
	const own = pointOf(createPublicKey(privateKey));
	const key = derive(shared, Buffer.concat([share, own]), X25519_LABEL);
	return unseal(key, Buffer.alloc(12), stanza.body);
}

// ---- reading and writing ----------------------------------------------------------------------------------------------

/** `read(n)` over files in order (or descriptor 0): exactly n bytes, fewer only at the end. Close it when done. */
export function openInput(paths) {
	const list = Array.isArray(paths) ? [...paths] : [paths];
	let descriptor = null;
	let own = false;
	const next = () => {
		if (descriptor !== null && own) closeSync(descriptor);
		descriptor = null;
		if (list.length === 0) return false;
		const path = list.shift();
		own = path !== 0;
		descriptor = own ? openSync(path, "r") : 0;
		return true;
	};
	const read = (wanted) => {
		const buffer = Buffer.alloc(wanted);
		let filled = 0;
		while (filled < wanted) {
			if (descriptor === null && !next()) break;
			let count;
			try {
				count = readSync(descriptor, buffer, filled, wanted - filled, null);
			} catch (error) {
				// A pipe on standard input that is not ready or already closed.
				if (error.code === "EAGAIN") continue;
				if (error.code === "EOF") count = 0;
				else throw error;
			}
			if (count === 0) {
				if (!next()) break;
			} else {
				filled += count;
			}
		}
		return filled === wanted ? buffer : buffer.subarray(0, filled);
	};
	read.close = () => {
		if (descriptor !== null && own) closeSync(descriptor);
		descriptor = null;
		list.length = 0;
	};
	return read;
}

function readHeader(read) {
	const lines = [];
	let size = 0;
	let line = [];
	for (;;) {
		const byte = read(1);
		size += 1;
		if (byte.length === 0 || size > HEADER_LIMIT) {
			throw new AgeError("this is not an age file, or its header is cut short");
		}
		if (byte[0] !== 0x0a) {
			line.push(byte[0]);
			continue;
		}
		const text = Buffer.from(line).toString("latin1");
		line = [];
		if (lines.length === 0 && text !== VERSION_LINE) {
			throw new AgeError(
				"this is not an age file (it does not start with age-encryption.org/v1)",
			);
		}
		lines.push(text);
		if (text.startsWith("---")) return lines;
	}
}

function parseHeader(lines) {
	const stanzas = [];
	let at = 1;
	while (at < lines.length - 1) {
		const head = lines[at];
		if (!head.startsWith("-> ")) throw new AgeError("the header is malformed");
		const args = head.slice(3).split(" ");
		if (args.some((argument) => !/^[\x21-\x7e]+$/.test(argument))) {
			throw new AgeError("the header is malformed");
		}
		at += 1;
		let encoded = "";
		for (;;) {
			const body = lines[at];
			if (body === undefined || at === lines.length - 1 || body.length > 64) {
				throw new AgeError("the header is malformed");
			}
			at += 1;
			encoded += body;
			if (body.length < 64) break;
		}
		const body = fromBase64(encoded);
		if (body === null) throw new AgeError("the header is malformed");
		stanzas.push({ args, body });
	}
	const last = lines[lines.length - 1];
	const mac = last.startsWith("--- ") ? fromBase64(last.slice(4)) : null;
	if (stanzas.length === 0 || mac === null || mac.length !== 32) {
		throw new AgeError("the header is malformed");
	}
	const signed = Buffer.from(`${lines.slice(0, -1).join("\n")}\n---`, "latin1");
	return { stanzas, mac, signed };
}

/**
 * The plain bytes of an age file, chunk by chunk. `read` is an input of `openInput`, `identities` the secret keys of
 * `parseIdentities`. Throws AgeError before any byte of a chunk that does not verify.
 */
export function* decryptChunks(read, identities) {
	const header = parseHeader(readHeader(read));
	let fileKey = null;
	for (const stanza of header.stanzas) {
		if (stanza.args[0] !== "X25519") continue;
		for (const secret of identities) {
			fileKey = unwrapWith(secret, stanza);
			if (fileKey !== null) break;
		}
		if (fileKey !== null) break;
	}
	if (fileKey === null) {
		throw new AgeError(
			"this key does not open the file: it was encrypted to another key",
		);
	}
	const mac = headerMac(fileKey, header.signed);
	if (!timingSafeEqual(mac, header.mac)) {
		throw new AgeError("the header was changed after the file was encrypted");
	}
	const nonce = read(16);
	if (nonce.length !== 16) throw new AgeError("the file is cut short");
	const key = derive(fileKey, nonce, "payload");
	const sealedBytes = CHUNK_BYTES + TAG_BYTES;
	let current = read(sealedBytes);
	if (current.length === 0) throw new AgeError("the file is cut short");
	for (let counter = 0; ; counter += 1) {
		const following =
			current.length === sealedBytes ? read(sealedBytes) : Buffer.alloc(0);
		const last = following.length === 0;
		const plain = unseal(key, chunkNonce(counter, last), current);
		if (plain === null) {
			throw new AgeError(
				"the file is damaged or cut short: a chunk does not verify",
			);
		}
		if (plain.length === 0 && counter > 0) {
			throw new AgeError("the file is damaged: an empty chunk at its end");
		}
		yield plain;
		if (last) return;
		current = following;
	}
}

/** An age file for these recipients (public keys of `parseRecipients`), piece by piece. */
export function* encryptChunks(read, recipients) {
	if (recipients.length === 0) throw new AgeError("no recipient was given");
	const fileKey = randomBytes(FILE_KEY_BYTES);
	const signed = `${VERSION_LINE}\n${recipients.map((point) => wrapFor(point, fileKey)).join("")}---`;
	yield Buffer.from(
		`${signed} ${base64(headerMac(fileKey, Buffer.from(signed, "latin1")))}\n`,
		"latin1",
	);
	const nonce = randomBytes(16);
	yield nonce;
	const key = derive(fileKey, nonce, "payload");
	let current = read(CHUNK_BYTES);
	for (let counter = 0; ; counter += 1) {
		const following =
			current.length === CHUNK_BYTES ? read(CHUNK_BYTES) : Buffer.alloc(0);
		const last = following.length === 0;
		yield seal(key, chunkNonce(counter, last), current);
		if (last) return;
		current = following;
	}
}

function drain(chunks, output) {
	const descriptor = output === undefined ? 1 : openSync(output, "w", 0o600);
	let finished = false;
	try {
		for (const chunk of chunks) {
			let written = 0;
			while (written < chunk.length) {
				try {
					written += writeSync(
						descriptor,
						chunk,
						written,
						chunk.length - written,
					);
				} catch (error) {
					// A pipe on standard output that is full: try again.
					if (error.code !== "EAGAIN") throw error;
				}
			}
		}
		finished = true;
	} finally {
		if (descriptor !== 1) {
			closeSync(descriptor);
			// A run that failed leaves no file: with a wrong key it would be empty, and with a damaged input it would
			// hold the plain chunks that came before the damage.
			if (!finished) rmSync(output, { force: true });
		}
	}
}

/** Decrypts `input` (a path, or paths read as one file) into the file `output` with an identity file's keys. */
export function decryptFile({ input, output, identityFile }) {
	const identities = parseIdentities(readIdentityFile(identityFile));
	const read = openInput(input);
	try {
		drain(decryptChunks(read, identities), output);
	} finally {
		read.close();
	}
}

/** Encrypts the file `input` into `output` for the recipients (text: one "age1…" per line). */
export function encryptFile({ input, output, recipients }) {
	const points = parseRecipients(recipients);
	const read = openInput(input);
	try {
		drain(encryptChunks(read, points), output);
	} finally {
		read.close();
	}
}

/** An identity file's text. The message of a failure names no path content. */
export function readIdentityFile(path) {
	try {
		return readFileSync(path, "utf8");
	} catch {
		throw new AgeError("the identity file could not be read");
	}
}

/** Writes a new identity file (never over an existing one) and answers its public recipient. */
export function writeIdentityFile(path, now = new Date()) {
	const identity = generateIdentity();
	const recipient = identityToRecipient(identity);
	try {
		writeFileSync(
			path,
			`# created: ${now.toISOString()}\n# public key: ${recipient}\n${identity}\n`,
			{ flag: "wx", mode: 0o600 },
		);
	} catch (error) {
		throw new AgeError(
			error.code === "EEXIST"
				? "that file exists already; a key file is never overwritten"
				: "the key file could not be written",
		);
	}
	return recipient;
}

// ---- the command -----------------------------------------------------------------------------------------------------

const USAGE = `usage:
  age-node.mjs --decrypt -i <identity file> [-o <output>] [<input>]
  age-node.mjs -r <recipient> | -R <recipients file> [-o <output>] [<input>]
  age-node.mjs keygen -o <new identity file>
  age-node.mjs fingerprint -i <identity file> | -r <recipient> | -R <recipients file>
  age-node.mjs --version`;

function parseCommand(argv) {
	const options = {
		decrypt: false,
		keygen: false,
		fingerprint: false,
		version: false,
		identities: [],
		recipients: [],
		recipientFiles: [],
		output: undefined,
		input: undefined,
	};
	const valued = {
		"-i": "identities",
		"--identity": "identities",
		"-r": "recipients",
		"--recipient": "recipients",
		"-R": "recipientFiles",
		"--recipients-file": "recipientFiles",
	};
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--decrypt" || argument === "-d") options.decrypt = true;
		else if (argument === "--version") options.version = true;
		else if (argument === "keygen" && index === 0) options.keygen = true;
		else if (argument === "fingerprint" && index === 0)
			options.fingerprint = true;
		else if (
			argument === "-o" ||
			argument === "--output" ||
			argument in valued
		) {
			const value = argv[index + 1];
			if (value === undefined) throw new AgeError(`${argument} needs a value`);
			if (argument in valued) options[valued[argument]].push(value);
			else options.output = value;
			index += 1;
		} else if (argument.startsWith("-") && argument !== "-") {
			throw new AgeError(`unknown option ${argument}`);
		} else if (options.input === undefined) {
			options.input = argument;
		} else {
			throw new AgeError("only one input file can be given");
		}
	}
	return options;
}

function main(argv) {
	const options = parseCommand(argv);
	if (options.version) {
		console.log("age-node 1 (age-encryption.org/v1, X25519, Node's crypto)");
		return;
	}
	if (options.keygen) {
		if (options.output === undefined) {
			throw new AgeError("keygen needs -o <new identity file>");
		}
		console.log(`Public key: ${writeIdentityFile(options.output)}`);
		return;
	}
	if (options.fingerprint) {
		const recipients = [
			...options.recipients,
			...options.recipientFiles.map((file) => {
				try {
					return readFileSync(file, "utf8");
				} catch {
					throw new AgeError("the recipients file could not be read");
				}
			}),
		].join("\n");
		// A line that is no public key is refused, not hashed: a fingerprint of a typing mistake would look like one.
		if (recipients.trim() !== "") parseRecipients(recipients);
		const fingerprints = [
			...options.identities.flatMap((file) =>
				identityFingerprints(readIdentityFile(file)),
			),
			...(recipients.trim() === "" ? [] : recipientFingerprints(recipients)),
		];
		if (fingerprints.length === 0) {
			throw new AgeError(
				"fingerprint needs -i <identity file>, -r <recipient> or -R <recipients file>",
			);
		}
		console.log(
			`${fingerprints.length} public key(s), fingerprint: ${fingerprints.join(", ")}`,
		);
		return;
	}
	const input =
		options.input === undefined || options.input === "-" ? 0 : options.input;
	if (options.decrypt) {
		if (options.identities.length === 0) {
			throw new AgeError("--decrypt needs -i <identity file>");
		}
		const identities = options.identities.flatMap((file) =>
			parseIdentities(readIdentityFile(file)),
		);
		const read = openInput(input);
		try {
			drain(decryptChunks(read, identities), options.output);
		} finally {
			read.close();
		}
		return;
	}
	const recipients = [
		...options.recipients,
		...options.recipientFiles.map((file) => {
			try {
				return readFileSync(file, "utf8");
			} catch {
				throw new AgeError("the recipients file could not be read");
			}
		}),
	].join("\n");
	if (recipients.trim() === "") throw new AgeError(USAGE);
	const read = openInput(input);
	try {
		drain(encryptChunks(read, parseRecipients(recipients)), options.output);
	} finally {
		read.close();
	}
}

/** Whether this file is the program that was started, also when it was reached through a linked folder. */
function startedDirectly() {
	if (!process.argv[1]) return false;
	try {
		return (
			realpathSync(process.argv[1]) ===
			realpathSync(fileURLToPath(import.meta.url))
		);
	} catch {
		return false;
	}
}

if (startedDirectly()) {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		if (error.code === "EPIPE") process.exit(0);
		if (!(error instanceof AgeError)) {
			console.error(`age-node: failed (${error.code ?? error.name})`);
			process.exit(1);
		}
		console.error(`age-node: ${error.message}`);
		process.exit(1);
	}
}
