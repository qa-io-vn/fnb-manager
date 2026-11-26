import type { ResizedPhoto } from "./source";

/**
 * Menu photos are resized in the browser before they leave it (deep dive 3.2): a main image at most 640 px wide under
 * 120 kB and a thumbnail at most 320 px wide under 40 kB, as WebP, or JPEG where the browser cannot encode WebP. The
 * Storage bucket refuses anything over 300 kB or of another type, so the budget here is the first fence, not the only.
 */

export const MAIN_WIDTH = 640;
export const THUMB_WIDTH = 320;
export const MAIN_BUDGET_BYTES = 120 * 1024;
export const THUMB_BUDGET_BYTES = 40 * 1024;
export const ACCEPTED_INPUT_TYPES = [
	"image/webp",
	"image/jpeg",
	"image/png",
] as const;
/** a photo larger than this is refused before it is decoded */
export const INPUT_MAX_BYTES = 15 * 1024 * 1024;

const QUALITIES = [0.82, 0.72, 0.62, 0.52, 0.42] as const;
const SHRINK = 0.8;
const MIN_WIDTH = 120;

export interface DecodedImage {
	readonly width: number;
	readonly height: number;
}

export interface Canvas2D {
	drawImage(
		image: DecodedImage,
		x: number,
		y: number,
		width: number,
		height: number,
	): void;
}

export interface PhotoCanvas {
	width: number;
	height: number;
	getContext(kind: "2d"): Canvas2D | null;
	toBlob(
		callback: (blob: Blob | null) => void,
		type: string,
		quality: number,
	): void;
}

export interface PhotoDevice {
	decode(file: Blob): Promise<DecodedImage>;
	canvas(): PhotoCanvas;
}

export class PhotoError extends Error {
	readonly reason: "type" | "size" | "decode" | "budget";

	constructor(reason: "type" | "size" | "decode" | "budget") {
		super(`menu photo refused: ${reason}`);
		this.name = "PhotoError";
		this.reason = reason;
	}
}

function encode(
	canvas: PhotoCanvas,
	type: string,
	quality: number,
): Promise<Blob | null> {
	return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** The size of an image scaled down (never up) to a width. */
export function scaledSize(
	image: DecodedImage,
	width: number,
): { width: number; height: number } {
	const scale = Math.min(1, width / image.width);
	return {
		width: Math.max(1, Math.round(image.width * scale)),
		height: Math.max(1, Math.round(image.height * scale)),
	};
}

async function fit(
	device: PhotoDevice,
	image: DecodedImage,
	width: number,
	budget: number,
	type: "image/webp" | "image/jpeg",
): Promise<Blob | "unsupported"> {
	let target = width;
	while (target >= MIN_WIDTH) {
		const size = scaledSize(image, target);
		const canvas = device.canvas();
		canvas.width = size.width;
		canvas.height = size.height;
		const context = canvas.getContext("2d");
		if (context === null) throw new PhotoError("decode");
		context.drawImage(image, 0, 0, size.width, size.height);
		for (const quality of QUALITIES) {
			const blob = await encode(canvas, type, quality);
			if (blob === null) throw new PhotoError("decode");
			// A browser that cannot encode the type answers PNG instead (the HTML canvas rule).
			if (blob.type !== type) return "unsupported";
			if (blob.size <= budget) return blob;
		}
		target = Math.floor(Math.min(target, image.width) * SHRINK);
	}
	throw new PhotoError("budget");
}

export async function resizePhoto(
	file: Blob,
	device: PhotoDevice,
): Promise<ResizedPhoto> {
	if (!(ACCEPTED_INPUT_TYPES as readonly string[]).includes(file.type))
		throw new PhotoError("type");
	if (file.size > INPUT_MAX_BYTES) throw new PhotoError("size");
	let image: DecodedImage;
	try {
		image = await device.decode(file);
	} catch {
		throw new PhotoError("decode");
	}
	const webpMain = await fit(
		device,
		image,
		MAIN_WIDTH,
		MAIN_BUDGET_BYTES,
		"image/webp",
	);
	if (webpMain !== "unsupported") {
		const thumb = await fit(
			device,
			image,
			THUMB_WIDTH,
			THUMB_BUDGET_BYTES,
			"image/webp",
		);
		if (thumb !== "unsupported") {
			return {
				extension: "webp",
				contentType: "image/webp",
				main: webpMain,
				thumb,
			};
		}
	}
	const main = await fit(
		device,
		image,
		MAIN_WIDTH,
		MAIN_BUDGET_BYTES,
		"image/jpeg",
	);
	const thumb = await fit(
		device,
		image,
		THUMB_WIDTH,
		THUMB_BUDGET_BYTES,
		"image/jpeg",
	);
	if (main === "unsupported" || thumb === "unsupported")
		throw new PhotoError("decode");
	return { extension: "jpg", contentType: "image/jpeg", main, thumb };
}

/** The browser's canvas and image decoder. */
export function browserPhotoDevice(): PhotoDevice {
	return {
		async decode(file) {
			return createImageBitmap(file);
		},
		canvas() {
			return document.createElement("canvas") as unknown as PhotoCanvas;
		},
	};
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** The Storage paths of a photo: <tenant>/<brand>/<uuid>.<ext> and its thumbnail <uuid>-thumb.<ext>. */
export function photoPaths(
	tenantId: string,
	brandId: string,
	photoId: string,
	extension: ResizedPhoto["extension"],
): { main: string; thumb: string } {
	const base = `${tenantId.toLowerCase()}/${brandId.toLowerCase()}/${photoId.toLowerCase()}`;
	return { main: `${base}.${extension}`, thumb: `${base}-thumb.${extension}` };
}

/** The thumbnail path of a stored main photo path, or null for a path that is not one. */
export function thumbPathOf(path: string): string | null {
	const match = new RegExp(`^(${UUID}/${UUID}/${UUID})\\.(webp|jpg|png)$`).exec(
		path,
	);
	return match === null ? null : `${match[1]}-thumb.${match[2]}`;
}

/** online_menu_items.photo_path: <tenant>/<brand>/<uuid>.(webp|jpg|png) of the row's own tenant and brand. */
export function photoPathValid(
	path: string,
	tenantId: string,
	brandId: string,
): boolean {
	return new RegExp(
		`^${tenantId.toLowerCase()}/${brandId.toLowerCase()}/${UUID}\\.(webp|jpg|png)$`,
	).test(path);
}
