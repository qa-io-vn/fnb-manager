/**
 * Test design (ISTQB): boundary values of the photo budget (a main image of at most 640 px under 120 kB, a thumbnail
 * of at most 320 px under 40 kB) with a fake canvas whose encoded size follows the pixels and the quality; equivalence
 * partitions of the input (accepted types, a wrong type, too large, undecodable) and of the browser (encodes WebP or
 * not); the Storage paths and their shape check.
 */
import { describe, expect, it } from "vitest";
import {
	MAIN_BUDGET_BYTES,
	MAIN_WIDTH,
	type PhotoCanvas,
	type PhotoDevice,
	PhotoError,
	photoPaths,
	photoPathValid,
	resizePhoto,
	scaledSize,
	THUMB_BUDGET_BYTES,
	THUMB_WIDTH,
	thumbPathOf,
} from "./photo";

const TENANT = "11111111-1111-4111-8111-111111111111";
const BRAND = "22222222-2222-4222-8222-222222222222";
const PHOTO = "33333333-3333-4333-8333-333333333333";

interface Drawn {
	readonly type: string;
	readonly width: number;
	readonly height: number;
	readonly quality: number;
	readonly size: number;
}

/** A canvas whose encoded size is bytesPerPixel x pixels x quality; a browser without WebP answers PNG. */
function fakeDevice(
	image: { width: number; height: number },
	options: { bytesPerPixel: number; webp?: boolean; decodes?: boolean },
): PhotoDevice & { drawn: Drawn[] } {
	const drawn: Drawn[] = [];
	return {
		drawn,
		async decode() {
			if (options.decodes === false) throw new Error("bad image");
			return image;
		},
		canvas() {
			const canvas: PhotoCanvas = {
				width: 0,
				height: 0,
				getContext: () => ({ drawImage: () => undefined }),
				toBlob(callback, type, quality) {
					const actual =
						type === "image/webp" && options.webp === false
							? "image/png"
							: type;
					const size = Math.round(
						canvas.width * canvas.height * options.bytesPerPixel * quality,
					);
					drawn.push({
						type: actual,
						width: canvas.width,
						height: canvas.height,
						quality,
						size,
					});
					callback(new Blob([new Uint8Array(size)], { type: actual }));
				},
			};
			return canvas;
		},
	};
}

function file(type = "image/jpeg", size = 2_000_000): Blob {
	return new Blob([new Uint8Array(size)], { type });
}

describe("scaledSize", () => {
	it("scales down to the width and never up", () => {
		expect(scaledSize({ width: 1280, height: 960 }, MAIN_WIDTH)).toEqual({
			width: 640,
			height: 480,
		});
		expect(scaledSize({ width: 400, height: 300 }, MAIN_WIDTH)).toEqual({
			width: 400,
			height: 300,
		});
		expect(scaledSize({ width: 641, height: 641 }, MAIN_WIDTH).width).toBe(640);
	});
});

describe("resizePhoto", () => {
	it("makes a WebP main image of at most 640 px under 120 kB and a 320 px thumbnail under 40 kB", async () => {
		const device = fakeDevice(
			{ width: 4000, height: 3000 },
			{ bytesPerPixel: 0.3 },
		);
		const photo = await resizePhoto(file(), device);
		expect(photo.extension).toBe("webp");
		expect(photo.contentType).toBe("image/webp");
		expect(photo.main.size).toBeLessThanOrEqual(MAIN_BUDGET_BYTES);
		expect(photo.thumb.size).toBeLessThanOrEqual(THUMB_BUDGET_BYTES);
		const widths = device.drawn.map((drawn) => drawn.width);
		expect(Math.max(...widths)).toBeLessThanOrEqual(MAIN_WIDTH);
		expect(device.drawn.some((drawn) => drawn.width === THUMB_WIDTH)).toBe(
			true,
		);
	});

	it("lowers the quality, then the size, until the budget holds", async () => {
		const device = fakeDevice(
			{ width: 640, height: 640 },
			{ bytesPerPixel: 0.9 },
		);
		const photo = await resizePhoto(file(), device);
		expect(photo.main.size).toBeLessThanOrEqual(MAIN_BUDGET_BYTES);
		const main = device.drawn.filter((drawn) => drawn.width > THUMB_WIDTH);
		expect(main.at(0)?.quality).toBe(0.82);
		expect(main.length).toBeGreaterThan(1);
		expect(main.at(-1)?.width).toBeLessThan(640);
	});

	it("keeps a photo just inside the budget at the first quality and refuses none", async () => {
		const exact = MAIN_BUDGET_BYTES / (640 * 640 * 0.82);
		const device = fakeDevice(
			{ width: 640, height: 640 },
			{ bytesPerPixel: exact },
		);
		const photo = await resizePhoto(file(), device);
		expect(photo.main.size).toBeLessThanOrEqual(MAIN_BUDGET_BYTES);
		expect(device.drawn[0]?.quality).toBe(0.82);
		expect(device.drawn[0]?.width).toBe(640);
	});

	it("falls back to JPEG when the browser cannot encode WebP", async () => {
		const device = fakeDevice(
			{ width: 2000, height: 1500 },
			{ bytesPerPixel: 0.3, webp: false },
		);
		const photo = await resizePhoto(file("image/png"), device);
		expect(photo.extension).toBe("jpg");
		expect(photo.contentType).toBe("image/jpeg");
		expect(photo.main.type).toBe("image/jpeg");
		expect(photo.thumb.type).toBe("image/jpeg");
	});

	it.each([
		["image/gif", 1000, "type"],
		["image/svg+xml", 1000, "type"],
		["image/jpeg", 15 * 1024 * 1024 + 1, "size"],
	] as const)(
		"refuses a %s photo of %i bytes: %s",
		async (type, size, reason) => {
			const device = fakeDevice(
				{ width: 10, height: 10 },
				{ bytesPerPixel: 1 },
			);
			await expect(resizePhoto(file(type, size), device)).rejects.toMatchObject(
				{
					reason,
				},
			);
			expect(device.drawn).toEqual([]);
		},
	);

	it("refuses an image the browser cannot decode", async () => {
		const device = fakeDevice(
			{ width: 10, height: 10 },
			{ bytesPerPixel: 1, decodes: false },
		);
		await expect(resizePhoto(file(), device)).rejects.toBeInstanceOf(
			PhotoError,
		);
	});

	it("gives up on an image that never fits the budget", async () => {
		const device = fakeDevice(
			{ width: 640, height: 640 },
			{ bytesPerPixel: 1000 },
		);
		await expect(resizePhoto(file(), device)).rejects.toMatchObject({
			reason: "budget",
		});
	});
});

describe("photo paths", () => {
	it("stores a photo under its tenant and brand, with a thumbnail beside it", () => {
		expect(photoPaths(TENANT, BRAND, PHOTO, "webp")).toEqual({
			main: `${TENANT}/${BRAND}/${PHOTO}.webp`,
			thumb: `${TENANT}/${BRAND}/${PHOTO}-thumb.webp`,
		});
		expect(thumbPathOf(`${TENANT}/${BRAND}/${PHOTO}.jpg`)).toBe(
			`${TENANT}/${BRAND}/${PHOTO}-thumb.jpg`,
		);
		expect(thumbPathOf("../../etc/passwd")).toBeNull();
	});

	it.each([
		[`${TENANT}/${BRAND}/${PHOTO}.webp`, true],
		[`${TENANT}/${BRAND}/${PHOTO}.png`, true],
		[`${TENANT}/${BRAND}/${PHOTO}.gif`, false],
		[`${BRAND}/${TENANT}/${PHOTO}.webp`, false],
		[`${TENANT}/${BRAND}/${PHOTO}-thumb.webp`, false],
		[`${TENANT}/${BRAND}/../${PHOTO}.webp`, false],
	] as const)("checks the shape of %s: %s", (path, valid) => {
		expect(photoPathValid(path, TENANT, BRAND)).toBe(valid);
	});
});
