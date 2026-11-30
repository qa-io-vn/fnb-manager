import { PhotoError } from "@fnb/zalo-mini";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { preparePhoto, uploadBillPhoto } from "./till-photo";

// counter:unit/till-photo (ADR-079, Design 1 screen 03): the bill's photo.
// - equivalence partitions of the camera's picture: shrunk to a JPEG; one that stays too big; one that cannot be read;
// - decision table of the upload: the server's place refused (the order closed), a JPEG over the place's limit, Storage
//   refusing, nothing answering, and the success answering the server's path with the SHA-256 of the uploaded bytes;
// - security: the upload never overwrites (upsert false) and sends the content type the place names.

const state = vi.hoisted(() => ({
	resized: null as unknown,
	place: null as unknown,
	uploads: [] as { bucket: string; path: string; options: unknown }[],
	uploadError: null as unknown,
	rpcThrows: false,
}));

vi.mock("@fnb/zalo-mini", async (original) => {
	const actual = await original<typeof import("@fnb/zalo-mini")>();
	return {
		...actual,
		resizePhoto: async () => {
			if (state.resized instanceof Error) throw state.resized;
			return state.resized;
		},
	};
});

const client = {
	rpc: async () => {
		if (state.rpcThrows) throw new Error("Failed to fetch");
		return { data: state.place, error: null };
	},
	storage: {
		from: (bucket: string) => ({
			upload: async (path: string, _blob: Blob, options: unknown) => {
				state.uploads.push({ bucket, path, options });
				return { data: null, error: state.uploadError };
			},
		}),
	},
} as unknown as SupabaseClient;

const PLACE = {
	state: "ok",
	refusal: null,
	photo: {
		bucket: "ops-brand-1",
		path: "t/s/till-bill/o/0123456789abcdef0123456789abcdef.jpg",
		content_type: "image/jpeg",
		max_bytes: 8,
	},
};

beforeEach(() => {
	state.resized = {
		blob: new Blob(["jpeg"]),
		width: 10,
		height: 10,
		quality: 0.85,
	};
	state.place = PLACE;
	state.uploads = [];
	state.uploadError = null;
	state.rpcThrows = false;
});

describe("the camera's picture", () => {
	it("is shrunk to the JPEG the bucket takes", async () => {
		const prepared = await preparePhoto(new Blob(["raw"]));
		expect(prepared).toEqual({ ok: true, blob: expect.any(Blob) });
	});
	it("says a picture that stays too big, and one that cannot be read", async () => {
		state.resized = new PhotoError("too-large");
		expect(await preparePhoto(new Blob(["raw"]))).toEqual({
			ok: false,
			problem: "tooBig",
		});
		state.resized = new PhotoError("unreadable");
		expect(await preparePhoto(new Blob(["raw"]))).toEqual({
			ok: false,
			problem: "unreadable",
		});
		state.resized = new Error("anything else");
		expect(await preparePhoto(new Blob(["raw"]))).toEqual({
			ok: false,
			problem: "unreadable",
		});
	});
});

describe("the upload", () => {
	it("puts the JPEG at the server's place, never over another, and answers its path and SHA-256", async () => {
		const uploaded = await uploadBillPhoto(client, "o", new Blob(["abc"]));
		// SHA-256 of "abc"
		expect(uploaded).toEqual({
			ok: true,
			path: PLACE.photo.path,
			hash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		});
		expect(state.uploads).toEqual([
			{
				bucket: "ops-brand-1",
				path: PLACE.photo.path,
				options: { contentType: "image/jpeg", upsert: false },
			},
		]);
	});
	it.each([
		[
			"the order closed",
			() => {
				state.place = {
					state: "refused",
					refusal: "order_closed",
					photo: null,
				};
			},
			"closed",
		],
		[
			"a JPEG over the place's limit",
			() => {
				state.place = { ...PLACE, photo: { ...PLACE.photo, max_bytes: 2 } };
			},
			"tooBig",
		],
		[
			"Storage refusing",
			() => {
				state.uploadError = {
					message: "new row violates row-level security policy",
				};
			},
			"upload",
		],
		[
			"nothing answering",
			() => {
				state.rpcThrows = true;
			},
			"upload",
		],
	])("says %s", async (_case, arrange, problem) => {
		arrange();
		expect(await uploadBillPhoto(client, "o", new Blob(["abc"]))).toEqual({
			ok: false,
			problem,
		});
	});
});
