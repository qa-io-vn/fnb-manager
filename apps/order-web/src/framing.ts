// The ordering site inside another page (clickjacking, design proposal 2.3): a meta CSP cannot carry frame-ancestors and
// GitHub Pages sends no header, so the page checks for itself and, framed, shows only a static line telling the guest
// to open the shop's address directly: no form, no button, no session.

/** Whether the page runs inside a frame (a frame of another origin that hides its top counts as framed). */
export function isFramed(view: Pick<Window, "top" | "self"> = window): boolean {
	try {
		return view.top !== view.self;
	} catch {
		return true;
	}
}
