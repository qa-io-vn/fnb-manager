import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The live tests' switches read a .env when LIVE=1; here they see none, so only the stubbed values decide.
vi.mock("node:fs", () => ({ existsSync: () => false }));

async function liveEnabledWith(
	values: Readonly<Record<string, string | undefined>>,
): Promise<boolean> {
	for (const [name, value] of Object.entries(values)) {
		vi.stubEnv(name, value);
	}
	return (await import("../live/accounts.js")).liveEnabled;
}

const ALL = { LIVE: "1", IPOS_REAL_API: "on", POS_ACCOUNTS_JSON: "[]" };

beforeEach(() => {
	vi.resetModules();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("the switches of the live tests (decision table)", () => {
	it("lets them call the POS only with LIVE=1, IPOS_REAL_API=on and accounts", async () => {
		expect(await liveEnabledWith(ALL)).toBe(true);
	});

	it.each([
		["IPOS_REAL_API is off", { ...ALL, IPOS_REAL_API: "off" }],
		["IPOS_REAL_API is empty", { ...ALL, IPOS_REAL_API: "" }],
		["IPOS_REAL_API is unset", { ...ALL, IPOS_REAL_API: undefined }],
		["LIVE is unset", { ...ALL, LIVE: undefined }],
		["there are no accounts", { ...ALL, POS_ACCOUNTS_JSON: undefined }],
	])("skips them when %s", async (_case, values) => {
		expect(await liveEnabledWith(values)).toBe(false);
	});
});
