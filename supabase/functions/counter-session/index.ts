import { handleCounterSession } from "./handler.ts";

function connectionHost(address: Deno.Addr): string | null {
	return "hostname" in address ? address.hostname : null;
}

Deno.serve((request, info) =>
	handleCounterSession(request, Deno.env.toObject(), {
		connectionAddress: () => connectionHost(info.remoteAddr),
	}),
);
