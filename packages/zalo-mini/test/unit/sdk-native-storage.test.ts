// The Zalo build's nativeStorage without zod (G-107), against zmp-sdk 2.53.3's own: techniques: equivalence partitions
// and boundaries of a key and a value (a word, one character, empty, blanks only, padded, not a string: number, NaN,
// null, undefined, array, object), each compared with the SDK's zod check; a decision table of the environment (inside
// the Zalo app or its web view, a client too old for storage, a plain browser) compared API by API with the SDK's own
// native-storage modules on the same stand-in bridge; security: a refused key never reaches the phone's storage.
import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
	env: { isMp: true, isMpWeb: false },
	supported: true,
	calls: [] as unknown[][],
}));

vi.mock("zmp-sdk/apis/appEnv/index.js", () => ({ default: bridge.env }));
vi.mock("zmp-sdk/apis/common/utils.js", async (original) => ({
	...(await original<object>()),
	isAPISupport: () => bridge.supported,
}));
vi.mock("zmp-sdk/apis/common/apis/general/storage/index.js", () => ({
	default: {
		getItem: (key: string) => {
			bridge.calls.push(["getItem", key]);
			return `value of ${key}`;
		},
		setItem: (key: string, value: string) => {
			bridge.calls.push(["setItem", key, value]);
		},
		removeItem: (key: string) => {
			bridge.calls.push(["removeItem", key]);
		},
		clearStorageSync: () => {
			bridge.calls.push(["clear"]);
		},
		getStorageInfoSync: () => {
			bridge.calls.push(["info"]);
			return { currentSize: 1, limitSize: 2 };
		},
	},
}));

const { nativeStorage, trimmedString } = await import(
	"../../src/sdk/native-storage"
);
const sdk = (await import("zmp-sdk/apis/apis/native-storage/index.js"))
	.nativeStorage as typeof nativeStorage;
const z = (
	await import(
		// @ts-expect-error the SDK's copy of zod has no types of its own
		"zmp-sdk/apis/external/zod/lib/index.mjs.js"
	)
).default as {
	string(): {
		trim(): {
			min(n: number): { safeParse(v: unknown): unknown };
			safeParse(v: unknown): unknown;
		};
	};
};

const VALUES: readonly unknown[] = [
	"fnb.language",
	"a",
	"",
	" ",
	"\t\n",
	"  padded  ",
	0,
	1.5,
	Number.NaN,
	null,
	undefined,
	[],
	["x"],
	{},
	true,
];

function shape(parsed: unknown): unknown {
	const answer = parsed as {
		success: boolean;
		data?: unknown;
		error?: {
			issues: { code: string; message: string; path: unknown[] }[];
		};
	};
	return answer.success
		? { success: true, data: answer.data }
		: {
				success: false,
				issues: answer.error?.issues.map(({ code, message, path }) => ({
					code,
					message,
					path,
				})),
			};
}

describe("the argument checks", () => {
	it.each(VALUES.map((value) => [value]))(
		"answer %j as zod's string().trim().min(1) does",
		(value) => {
			expect(shape(trimmedString(1).safeParse(value))).toEqual(
				shape(z.string().trim().min(1).safeParse(value)),
			);
		},
	);

	it.each(VALUES.map((value) => [value]))(
		"answer %j as zod's string().trim() does",
		(value) => {
			expect(shape(trimmedString(0).safeParse(value))).toEqual(
				shape(z.string().trim().safeParse(value)),
			);
		},
	);
});

type Outcome =
	| { readonly answer: unknown; readonly calls: unknown[][] }
	| {
			readonly refused: { readonly code: unknown; readonly message: string };
			readonly calls: unknown[][];
	  };

function outcome(run: () => unknown): Outcome {
	bridge.calls = [];
	try {
		const answer = run();
		return { answer, calls: bridge.calls };
	} catch (error) {
		const { code, message } = error as { code?: unknown; message: string };
		return { refused: { code, message }, calls: bridge.calls };
	}
}

const ENVIRONMENTS = [
	["inside the Zalo app", { isMp: true, isMpWeb: false }, true],
	["in Zalo's web view", { isMp: false, isMpWeb: true }, true],
	["on a client too old for storage", { isMp: true, isMpWeb: false }, false],
	["in a plain browser", { isMp: false, isMpWeb: false }, true],
] as const;

const KEYS: readonly unknown[] = ["fnb.language", " padded ", "", "  ", 7];

describe.each(ENVIRONMENTS)("nativeStorage %s", (_name, env, supported) => {
	beforeEach(() => {
		bridge.env.isMp = env.isMp;
		bridge.env.isMpWeb = env.isMpWeb;
		bridge.supported = supported;
	});

	it.each(KEYS.map((key) => [key]))("getItem(%j) as the SDK's", (key) => {
		expect(outcome(() => nativeStorage.getItem(key as string))).toEqual(
			outcome(() => sdk.getItem(key as string)),
		);
	});

	it.each(
		KEYS.flatMap((key) => [
			[key, "value"],
			[key, " spaced "],
			[key, ""],
			[key, 3],
		]),
	)("setItem(%j, %j) as the SDK's", (key, value) => {
		expect(
			outcome(() => nativeStorage.setItem(key as string, value as string)),
		).toEqual(outcome(() => sdk.setItem(key as string, value as string)));
	});

	it.each(KEYS.map((key) => [key]))("removeItem(%j) as the SDK's", (key) => {
		expect(outcome(() => nativeStorage.removeItem(key as string))).toEqual(
			outcome(() => sdk.removeItem(key as string)),
		);
	});

	it("clear and getStorageInfo as the SDK's", () => {
		expect(outcome(() => nativeStorage.clear())).toEqual(
			outcome(() => sdk.clear()),
		);
		expect(outcome(() => nativeStorage.getStorageInfo())).toEqual(
			outcome(() => sdk.getStorageInfo()),
		);
	});
});

describe("a refused key", () => {
	beforeEach(() => {
		bridge.env.isMp = true;
		bridge.env.isMpWeb = false;
		bridge.supported = true;
	});

	it.each([[""], ["   "], [null], [42]])(
		"%j never reaches the phone's storage",
		(key) => {
			const result = outcome(() =>
				nativeStorage.setItem(key as string, "secret"),
			);
			expect(result.calls).toEqual([]);
			expect("refused" in result).toBe(true);
		},
	);

	it("a good key reaches it as given, as the SDK does", () => {
		expect(outcome(() => nativeStorage.setItem("k", " v "))).toEqual({
			answer: undefined,
			calls: [["setItem", "k", " v "]],
		});
	});
});
