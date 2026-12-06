import { describe, expect, it } from "vitest";
import { orderWebPolicy, originOf } from "./csp";

// The page's CSP as design proposal 2.3 writes it: nothing by default, scripts and styles from the site only, network
// calls only to the brand's project (and a test stack's function address), images from the site, the project and
// data: addresses, no base, no form target. No 'unsafe-inline', no third-party host.

describe("orderWebPolicy", () => {
	it("is exactly the policy of 2.3 for a project", () => {
		expect(
			orderWebPolicy({ project: "https://abc.supabase.co", session: null }),
		).toBe(
			"default-src 'none'; script-src 'self'; connect-src https://abc.supabase.co; img-src 'self' https://abc.supabase.co data:; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'",
		);
	});
	it("adds a separate session address once", () => {
		expect(
			orderWebPolicy({
				project: "http://127.0.0.1:55321",
				session: "http://127.0.0.1:54400",
			}),
		).toContain("connect-src http://127.0.0.1:55321 http://127.0.0.1:54400;");
		expect(
			orderWebPolicy({ project: "https://a.co", session: "https://a.co" }),
		).toContain("connect-src https://a.co;");
	});
	it("connects nowhere without a project", () => {
		expect(orderWebPolicy({ project: null, session: null })).toContain(
			"connect-src 'none'",
		);
	});
	it("never allows inline code or styles", () => {
		const policy = orderWebPolicy({ project: "https://a.co", session: null });
		expect(policy).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
	});
	it("reads only http(s) origins", () => {
		expect(originOf("https://a.co/functions/v1/x")).toBe("https://a.co");
		expect(originOf("javascript:alert(1)")).toBeNull();
		expect(originOf("")).toBeNull();
		expect(originOf(undefined)).toBeNull();
		expect(originOf("not a url")).toBeNull();
	});
});
