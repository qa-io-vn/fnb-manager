// The counter's service worker (ADR-066): it makes the app installable and keeps the app shell, so a tablet that lost
// its network can reload the app. It never stores an API answer: orders, sessions and money always come from the
// network, and the app itself keeps the orders it shows.
//
// The worker lives in the app's own folder (the build's base path: "/" on a host of its own, "/<repository>/counter/"
// next to the manager app on GitHub Pages) and takes every address from its own location, so the same file serves
// either. Its cache name is the app's alone and only caches of that name family are removed, because a host shared
// with another app keeps that app's caches in the same storage. Every counter of a host keeps its shell in the one
// cache of this name, each under its own folder: the name stays as it is, since a worker with another name would
// remove the cache the other counters' shells are in.
//
// The page it keeps is the one of the build that last answered, never an older one. A tablet without its network is
// started from that page, and a page of a build of before would run that build's code with that build's storage keys
// (src/lib/counter-keys.ts: the sign-in is no longer under them, and every counter of the host shared them). So the
// page is kept again each time the network answers it, and a worker that installs asks the network for its shell past
// the browser's own cache. A change to this file makes every device install it at its next start with the network,
// which replaces the page the worker of before kept.
const SCOPE = new URL("./", self.location.href).pathname;
const CACHE_FAMILY = "fnb-counter-shell-";
const CACHE = `${CACHE_FAMILY}v1`;
const PAGE = `${SCOPE}index.html`;
const SHELL = ["", "index.html", "manifest.webmanifest", "icon.svg"].map(
	(name) => `${SCOPE}${name}`,
);

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) =>
				cache.addAll(
					SHELL.map((address) => new Request(address, { cache: "reload" })),
				),
			),
	);
	self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys
						.filter((key) => key.startsWith(CACHE_FAMILY) && key !== CACHE)
						.map((key) => caches.delete(key)),
				),
			)
			.then(() => self.clients.claim()),
	);
});

/**
 * Whether an address is the app's page as a start asks for it: its folder or the index.html in it, without a query
 * (the return of a sign-in carries its code there, and an answer is kept with the address it came from).
 */
function isAppPage(url) {
	return (url.pathname === SCOPE || url.pathname === PAGE) && url.search === "";
}

self.addEventListener("fetch", (event) => {
	const request = event.request;
	const url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== self.location.origin) {
		return;
	}
	if (request.mode === "navigate") {
		event.respondWith(
			fetch(request)
				.then((response) => {
					// the page the network answered is the one to start from next time: a full answer for the app's own page,
					// never a redirect, an error page or another document of the folder
					if (response.ok && !response.redirected && isAppPage(url)) {
						const copy = response.clone();
						event.waitUntil(
							caches
								.open(CACHE)
								.then((cache) => cache.put(PAGE, copy))
								.catch(() => undefined),
						);
					}
					return response;
				})
				.catch(() => caches.match(PAGE)),
		);
		return;
	}
	if (url.pathname.startsWith(`${SCOPE}assets/`)) {
		event.respondWith(
			caches.match(request).then(
				(cached) =>
					cached ??
					fetch(request).then((response) => {
						if (response.ok) {
							const copy = response.clone();
							caches.open(CACHE).then((cache) => cache.put(request, copy));
						}
						return response;
					}),
			),
		);
	}
});
