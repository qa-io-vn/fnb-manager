import { canvasPhotoCodec, PhotoError, resizePhoto } from "@fnb/zalo-mini";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * An item's photo (screen 21, "Ảnh món", optional): shrunk on the device to a JPEG the public bucket menu-photos takes
 * (at most 800 px on the long side and 300 kB), uploaded under <tenant>/<brand>/<uuid>.jpg, which the bucket lets only
 * owners and managers of every store of the brand write, then named in the item's save (the server checks that the
 * object is there: photo_missing otherwise).
 */

export const MENU_PHOTO_BUCKET = "menu-photos";
export const MENU_PHOTO_LIMITS = { maxLongSide: 800, maxBytes: 300_000 };

export type MenuPhotoProblem = "unreadable" | "tooBig" | "upload";

export type MenuPhotoUpload =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly problem: MenuPhotoProblem };

export function menuPhotoPath(
	tenant: string,
	brand: string,
	newId: () => string = () => crypto.randomUUID(),
): string {
	return `${tenant}/${brand}/${newId()}.jpg`;
}

export function menuPhotoUrl(
	client: SupabaseClient,
	path: string | null,
): string | null {
	if (path === null) return null;
	return client.storage.from(MENU_PHOTO_BUCKET).getPublicUrl(path).data
		.publicUrl;
}

export async function uploadMenuPhoto(
	client: SupabaseClient,
	tenant: string,
	brand: string,
	file: Blob,
): Promise<MenuPhotoUpload> {
	let blob: Blob;
	try {
		blob = (await resizePhoto(file, canvasPhotoCodec, MENU_PHOTO_LIMITS)).blob;
	} catch (error) {
		return {
			ok: false,
			problem:
				error instanceof PhotoError && error.reason === "too-large"
					? "tooBig"
					: "unreadable",
		};
	}
	const path = menuPhotoPath(tenant, brand);
	try {
		const { error } = await client.storage
			.from(MENU_PHOTO_BUCKET)
			.upload(path, blob, { contentType: "image/jpeg", upsert: false });
		if (error) return { ok: false, problem: "upload" };
	} catch {
		return { ok: false, problem: "upload" };
	}
	return { ok: true, path };
}
