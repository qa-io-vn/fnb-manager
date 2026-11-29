/**
 * The counter's base path: the folder of the host it is served from. It is "/" in development, in the tests and on a
 * host of its own, and a folder such as "/<repository>/counter/" when the counter shares a GitHub Pages site with the
 * manager app. This module has no dependency on the build or the browser, so the Vite configuration (which normalises
 * the build's VITE_BASE_PATH) and the app (which builds its return address and the printed QR address from the base
 * the build used) read one implementation.
 */

/**
 * The longest base path a build accepts. The sign-in function refuses a return address of more than 200 characters
 * (REDIRECT_URI_MAX_LENGTH), so this leaves 100 for the origin.
 */
export const BASE_PATH_MAX_LENGTH = 100;

/**
 * The characters of a base path. They are the characters the sign-in function accepts in the path of an https return
 * address (HTTPS_REDIRECT in supabase/functions/counter-session/handler.ts): a base outside this set would build but
 * could never sign in, so the build stops instead.
 */
const BASE_PATH_CHARACTERS = /^[A-Za-z0-9/_-]*$/;

/**
 * The base path of a build as Vite wants it: one leading and one trailing slash and no empty segment. A value that is
 * empty or only slashes is "/" (a host of its own). A value that could leave the host or change the folder (a scheme
 * or host, a dot segment, a query, a hash, a backslash, a space, an encoded character) or that is too long throws, so
 * the build fails instead of shipping a counter that loads nothing or cannot sign in. Doubled slashes collapse, so
 * "<configure-pages base_path>/counter/" is right whether the base path is "/repo" or empty.
 */
export function normalizeBasePath(value: string | undefined): string {
	const text = (value ?? "").trim();
	if (!BASE_PATH_CHARACTERS.test(text)) {
		throw new Error(
			`VITE_BASE_PATH "${text}" may hold only letters, digits, "-", "_" and "/"`,
		);
	}
	const segments = text.split("/").filter((segment) => segment !== "");
	const path = segments.length === 0 ? "/" : `/${segments.join("/")}/`;
	if (path.length > BASE_PATH_MAX_LENGTH) {
		throw new Error(
			`VITE_BASE_PATH is ${path.length} characters; at most ${BASE_PATH_MAX_LENGTH} are accepted`,
		);
	}
	return path;
}

/**
 * The address of the app itself: the origin and the base path, always with exactly one slash between them and one at
 * the end (the address the person is sent back to after Zalo, and the one a QR code opens).
 */
export function appAddress(origin: string, basePath: string): string {
	return `${origin.replace(/\/+$/, "")}${normalizeBasePath(basePath)}`;
}
