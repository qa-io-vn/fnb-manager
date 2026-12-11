// The counter's service worker (ADR-066): it makes the app installable and keeps the app shell, so a tablet that lost
// its network can reload the app. It never stores an API answer: orders, sessions and money always come from the
// network, and the app itself keeps the orders it shows.
//
// The worker lives in the app's own folder (the build's base path: "/" on a host of its own, "/<repository>/counter/"
// next to the manager app on GitHub Pages) and takes every address from its own location, so the same file serves
// either. Its cache name is the app's alone and only caches of that name family are removed, because a host shared
// with another app keeps that app's caches in the same storage.
const SCOPE = new URL("./", self.location.href).pathname;
const CACHE_FAMILY = "fnb-counter-shell-";
const CACHE = `${CACHE_FAMILY}v1`;
const SHELL = ["", "index.html", "manifest.webmanifest", "icon.svg"].map(
	(name) => `${SCOPE}${name}`,
);

self.addEventListener("install", (event) => {
	event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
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

self.addEventListener("fetch", (event) => {
	const request = event.request;
	const url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== self.location.origin) {
		return;
	}
	if (request.mode === "navigate") {
		event.respondWith(
			fetch(request).catch(() => caches.match(`${SCOPE}index.html`)),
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
