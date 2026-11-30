import { PhotoError, resizePhoto } from "@fnb/zalo-mini";
import type { SupabaseClient } from "@supabase/supabase-js";
import { photoHash, tillBillPhotoPath } from "./till-bill";

/**
 * The bill's photo (ADR-079): optional, taken with the camera, shrunk to a JPEG of at most 1 MiB, uploaded to the place
 * the server names in the brand's private bucket (a fresh name each time; staff of the store may write there, never
 * read back), and sent with "Lưu hóa đơn" as its path and SHA-256. The photo never leaves the device otherwise: no
 * log, no toast, no URL of it beyond the thumbnail's own blob address.
 */

export type PhotoProblem = "unreadable" | "tooBig" | "upload" | "closed";

export type UploadedPhoto =
	| { readonly ok: true; readonly path: string; readonly hash: string }
	| { readonly ok: false; readonly problem: PhotoProblem };

export type PreparedPhoto =
	| { readonly ok: true; readonly blob: Blob }
	| { readonly ok: false; readonly problem: PhotoProblem };

/** The camera's picture as the JPEG the bucket takes (the long side at most 1280 px, at most 1 MB). */
export async function preparePhoto(file: Blob): Promise<PreparedPhoto> {
	try {
		const resized = await resizePhoto(file);
		return { ok: true, blob: resized.blob };
	} catch (error) {
		return {
			ok: false,
			problem:
				error instanceof PhotoError && error.reason === "too-large"
					? "tooBig"
					: "unreadable",
		};
	}
}

/** Asks where to put the photo, uploads it there, and answers its path and hash; a refusal or a failure in words. */
export async function uploadBillPhoto(
	client: SupabaseClient,
	order: string,
	blob: Blob,
): Promise<UploadedPhoto> {
	try {
		const place = await tillBillPhotoPath(client, order);
		if (place.state !== "ok") return { ok: false, problem: "closed" };
		if (blob.size > place.photo.max_bytes)
			return { ok: false, problem: "tooBig" };
		const { error } = await client.storage
			.from(place.photo.bucket)
			.upload(place.photo.path, blob, {
				contentType: place.photo.content_type,
				upsert: false,
			});
		if (error) return { ok: false, problem: "upload" };
		const hash = await photoHash(await blob.arrayBuffer());
		return { ok: true, path: place.photo.path, hash };
	} catch {
		return { ok: false, problem: "upload" };
	}
}
