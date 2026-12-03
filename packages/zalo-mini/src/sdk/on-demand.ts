// biome-ignore lint/suspicious/noExplicitAny: an SDK API takes any arguments and answers a promise
type AsyncApi = (...args: any[]) => Promise<unknown>;

/** A module fetched once, on the first ask; a fetch that fails is tried again at the next ask. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
	let loading: Promise<T> | null = null;
	return () => {
		if (loading === null) {
			loading = load().catch((error: unknown) => {
				loading = null;
				throw error;
			});
		}
		return loading;
	};
}

/**
 * An SDK API whose module is fetched on its first call (G-107): every call waits for the module, then calls the API
 * with the same arguments, so its answer, its refusal and its success and fail callbacks are the API's own. A module
 * that cannot be fetched refuses the call, and the next call tries again.
 */
export function onDemand<F extends AsyncApi>(load: () => Promise<F>): F {
	const loaded = once(load);
	return (async (...args: Parameters<F>) =>
		(await loaded())(...args)) as unknown as F;
}

/** An SDK object, such as Payment, whose named methods are each called on the object once it is fetched. */
export function onDemandMethods<T extends object>(
	load: () => Promise<T>,
	methods: readonly (keyof T & string)[],
): T {
	const loaded = once(load);
	const object: Record<string, AsyncApi> = {};
	for (const method of methods) {
		object[method] = async (...args: unknown[]) => {
			const target = await loaded();
			const api = (target as Record<string, unknown>)[method];
			if (typeof api !== "function") {
				throw new Error(`the SDK has no ${method}`);
			}
			return (api as AsyncApi).apply(target, args);
		};
	}
	return Object.freeze(object) as unknown as T;
}
