/**
 * Clickjacking guard (security S10). GitHub Pages sends no headers and a meta policy ignores frame-ancestors, so the
 * app checks itself, as the first module of the bundle (no inline script): inside a frame it shows a static notice
 * with no control at all and the app never starts, so a click through a framing page reaches nothing.
 */
export function isFramed(view: Window = window): boolean {
	try {
		return view.top !== view.self;
	} catch {
		return true;
	}
}

export const FRAMED_NOTICE = "Mở trang này trong cửa sổ riêng.";

export function showFramedNotice(root: HTMLElement): void {
	const notice = root.ownerDocument.createElement("p");
	notice.textContent = FRAMED_NOTICE;
	notice.setAttribute("data-testid", "framed-notice");
	notice.className = "p-6 text-center";
	root.replaceChildren(notice);
}
