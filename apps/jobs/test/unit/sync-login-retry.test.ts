import { NIGHTLY_LOGIN_RETRY } from "@fnb/connector-ipos";
import { createRedactor } from "@fnb/sync";
import { describe, expect, it } from "vitest";
import { jobConnectOptions } from "../../src/commands/sync.js";
import { Output } from "../../src/output.js";

// jobs:unit/sync-login-retry: what `fnb sync window` and `fnb sync master` (the nightly job's commands) add to their
// connection: the nightly login retry (three attempts over about two minutes) and a writer that puts each retry line on
// stderr under the account's label, through the CLI's redaction; nothing on stdout.
// - equivalence partitions of the label: CI's numbered one, a local key;
// - security: a line that would hold a secret the redactor knows is masked before it is written.

function output(ci: boolean, secrets: readonly string[] = []) {
	const stdout: string[] = [];
	const stderr: string[] = [];
	const redact = createRedactor(secrets);
	return {
		stdout,
		stderr,
		output: new Output({
			ci,
			streams: {
				stdout: (text) => stdout.push(text),
				stderr: (text) => stderr.push(text),
			},
			redact,
		}),
	};
}

describe("jobConnectOptions", () => {
	it("asks for the nightly login retry", () => {
		const { output: out } = output(true);
		expect(jobConnectOptions({ output: out }, "account 1").loginRetry).toBe(
			NIGHTLY_LOGIN_RETRY,
		);
	});

	it.each([
		[true, "account 1"],
		[false, "account-key-local"],
	])("writes each line to stderr under the label (CI %s)", (ci, label) => {
		const run = output(ci);
		const { log } = jobConnectOptions({ output: run.output }, label);

		log?.("ipos login could not reach iPOS, retrying (attempt 1, attempts 3)");

		expect(run.stdout).toEqual([]);
		expect(run.stderr).toEqual([
			`${label}: ipos login could not reach iPOS, retrying (attempt 1, attempts 3)\n`,
		]);
	});

	it("passes every line through the CLI's redaction", () => {
		const secret = "s3cret-password-value";
		const run = output(true, [secret]);
		const { log } = jobConnectOptions({ output: run.output }, "account 1");

		log?.(`a line that should never hold ${secret}`);

		expect(run.stderr.join("")).not.toContain(secret);
	});
});
