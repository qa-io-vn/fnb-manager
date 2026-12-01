import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	MENU_PHOTO_BUCKET,
	MENU_PHOTO_LIMITS,
	menuPhotoPath,
	menuPhotoUrl,
	uploadMenuPhoto,
} from "./photo";

// counter:unit/menu-photo (screen 21, "Ảnh món"): the photo is shrunk on the device and uploaded to the public bucket
// menu-photos under <tenant>/<brand>/<uuid>.jpg, the path the database's check takes (menu_items_photo_path_check);
// equivalence partitions of the outcome: shrunk and uploaded, unreadable, still too big after shrinking, refused by the
// bucket (its policy: owners and managers of every store of the brand), no network; never an overwrite (upsert off).

const state = vi.hoisted(() => ({
	resize: null as null | (() => Promise<{ blob: Blob }>),
	limits: [] as unknown[],
}));

vi.mock("@fnb/zalo-mini", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fnb/zalo-mini")>();
	return {
		...actual,
		resizePhoto: async (_file: Blob, _codec: unknown, limits: unknown) => {
			state.limits.push(limits);
			if (state.resize === null) throw new Error("no resize scripted");
			return await state.resize();
		},
	};
});

const TENANT = "00000000-0000-4000-8000-000000000001";
const BRAND = "22222222-0000-4000-8000-0000000000b1";
const PATH =
	/^00000000-0000-4000-8000-000000000001\/22222222-0000-4000-8000-0000000000b1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;

function storage(
	upload: (path: string, blob: Blob, options: unknown) => Promise<unknown>,
) {
	const uploads: { bucket: string; path: string; options: unknown }[] = [];
	const client = {
		storage: {
			from: (bucket: string) => ({
				upload: async (path: string, blob: Blob, options: unknown) => {
					uploads.push({ bucket, path, options });
					return await upload(path, blob, options);
				},
				getPublicUrl: (path: string) => ({
					data: { publicUrl: `https://storage.example.com/${bucket}/${path}` },
				}),
			}),
		},
	};
	return { client: client as never, uploads };
}

beforeEach(() => {
	state.resize = null;
	state.limits = [];
});

describe("the photo's path and address", () => {
	it("is <tenant>/<brand>/<uuid>.jpg, a new one each time", () => {
		expect(menuPhotoPath(TENANT, BRAND)).toMatch(PATH);
		expect(menuPhotoPath(TENANT, BRAND)).not.toBe(menuPhotoPath(TENANT, BRAND));
		expect(menuPhotoPath(TENANT, BRAND, () => "fixed")).toBe(
			`${TENANT}/${BRAND}/fixed.jpg`,
		);
	});

	it("is the bucket's public address, or none without a photo", () => {
		const { client } = storage(async () => ({ error: null }));
		expect(menuPhotoUrl(client, null)).toBeNull();
		expect(menuPhotoUrl(client, "t/b/p.jpg")).toBe(
			"https://storage.example.com/menu-photos/t/b/p.jpg",
		);
	});
});

describe("uploading a photo (equivalence partitions of the outcome)", () => {
	const file = new Blob(["x"], { type: "image/png" });

	it("shrinks it to 800 px and 300 kB, uploads a JPEG once without overwriting, and answers its path", async () => {
		state.resize = async () => ({
			blob: new Blob(["small"], { type: "image/jpeg" }),
		});
		const { client, uploads } = storage(async () => ({ error: null }));
		const answer = await uploadMenuPhoto(client, TENANT, BRAND, file);
		expect(answer.ok).toBe(true);
		expect(answer.ok && answer.path).toMatch(PATH);
		expect(state.limits).toEqual([{ maxLongSide: 800, maxBytes: 300_000 }]);
		expect(MENU_PHOTO_LIMITS).toEqual({ maxLongSide: 800, maxBytes: 300_000 });
		expect(uploads).toHaveLength(1);
		expect(uploads[0]).toMatchObject({
			bucket: MENU_PHOTO_BUCKET,
			options: { contentType: "image/jpeg", upsert: false },
		});
		expect(uploads[0]?.path).toBe(answer.ok ? answer.path : "");
	});

	it.each([
		[
			"a photo that stays too big",
			async () => {
				const { PhotoError } = await import("@fnb/zalo-mini");
				throw new PhotoError("too-large");
			},
			"tooBig",
		],
		[
			"a photo that cannot be read",
			async () => {
				const { PhotoError } = await import("@fnb/zalo-mini");
				throw new PhotoError("unreadable");
			},
			"unreadable",
		],
		[
			"any other failure of the shrinking",
			async () => {
				throw new Error("canvas lost");
			},
			"unreadable",
		],
	])("answers %s without uploading", async (_, resize, problem) => {
		state.resize = resize as () => Promise<{ blob: Blob }>;
		const { client, uploads } = storage(async () => ({ error: null }));
		expect(await uploadMenuPhoto(client, TENANT, BRAND, file)).toEqual({
			ok: false,
			problem,
		});
		expect(uploads).toEqual([]);
	});

	it.each([
		[
			"refused by the bucket (not a manager of every store)",
			async () => ({
				error: { message: "new row violates row-level security" },
			}),
		],
		[
			"no network",
			async () => {
				throw new TypeError("Failed to fetch");
			},
		],
	])("answers 'upload' when it is %s", async (_, upload) => {
		state.resize = async () => ({ blob: new Blob(["small"]) });
		const { client } = storage(upload);
		expect(await uploadMenuPhoto(client, TENANT, BRAND, file)).toEqual({
			ok: false,
			problem: "upload",
		});
	});
});
