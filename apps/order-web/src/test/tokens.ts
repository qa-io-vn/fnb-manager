/** An unsigned JWT-shaped token with the given claims (the page never checks a signature: the server does). */
export function fakeToken(claims: Readonly<Record<string, unknown>>): string {
	const part = (value: unknown) =>
		btoa(JSON.stringify(value))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	return `${part({ alg: "HS256" })}.${part(claims)}.signature`;
}

export const GUEST_ID = "11111111-1111-4111-8111-111111111111";
export const TENANT_ID = "22222222-2222-4222-8222-222222222222";

export function guestToken(
	extra: Readonly<Record<string, unknown>> = {},
): string {
	return fakeToken({
		sub: GUEST_ID,
		app_metadata: { tenant_id: TENANT_ID, channel: "web" },
		...extra,
	});
}

export const DEVICE = `${"a".repeat(8)}-${"b".repeat(4)}-4${"c".repeat(3)}-8${"d".repeat(3)}-${"e".repeat(12)}.${"S".repeat(43)}`;
