import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NO_CONTACT, type ShopHours, type WebContact } from "./contact";
import { ShopContact } from "./shop-contact";
import { testCatalogs } from "./test/catalogs";

// The shop's contact under a delivery refusal (ISTQB): a decision table over the three fields (each present or absent:
// eight rows), equivalence partitioning of the hours a refusal tells (a next opening today, tomorrow or later, a closing
// time, none), and the security cases (error guessing): what a link that leaves the page must carry, and a value that
// did not pass the rules never drawn as an address.

const FULL: WebContact = {
	zalo: "https://zalo.me/0900000000",
	phone: "0900000000",
	website: "https://example.com/",
};
/** 20:00 on 10 December 2026 at the shop (UTC+7) */
const NOW = Date.parse("2026-12-10T13:00:00Z");

function show(
	props: {
		readonly contact?: WebContact | null;
		readonly hours?: ShopHours | null;
		readonly phone?: boolean;
		readonly tone?: "primary" | "secondary";
	},
	language: "vi" | "en" = "vi",
) {
	return render(
		<I18nProvider language={language} catalogs={testCatalogs} copy={null}>
			<ShopContact now={NOW} {...props} />
		</I18nProvider>,
	);
}

const FIELDS = ["zalo", "phone", "website"] as const;

describe("ShopContact", () => {
	// decision table: 2 × 2 × 2
	const rows = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => ({
		zalo: (bits & 1) !== 0,
		phone: (bits & 2) !== 0,
		website: (bits & 4) !== 0,
	}));
	it.each(rows)(
		"zalo $zalo, phone $phone, website $website: shows exactly the links given",
		(given) => {
			const { container } = show({
				contact: {
					zalo: given.zalo ? FULL.zalo : null,
					phone: given.phone ? FULL.phone : null,
					website: given.website ? FULL.website : null,
				},
			});
			for (const field of FIELDS) {
				const link = screen.queryByTestId(`shop-contact-${field}`);
				if (given[field]) expect(link, field).toBeInTheDocument();
				else expect(link, field).not.toBeInTheDocument();
			}
			const any = given.zalo || given.phone || given.website;
			expect(container.querySelectorAll("a")).toHaveLength(
				Number(given.zalo) + Number(given.phone) + Number(given.website),
			);
			// no field at all: not even an empty box
			if (!any) expect(container).toBeEmptyDOMElement();
		},
	);

	it("draws nothing for a brand without a contact, whatever hours the refusal tells", () => {
		const { container } = show({
			contact: NO_CONTACT,
			hours: { opensAt: "2026-12-11T00:00:00Z", closesAt: null },
		});
		expect(container).toBeEmptyDOMElement();
	});
	it("draws nothing for a build whose configuration has no contact at all", () => {
		expect(show({ contact: null }).container).toBeEmptyDOMElement();
		// the test build is the synthetic brand's, which gives none: the default is the build's own contact
		expect(show({}).container).toBeEmptyDOMElement();
	});

	it("the Zalo button opens the chat in a new tab, without an opener or a referrer", () => {
		show({ contact: FULL });
		const zalo = screen.getByTestId("shop-contact-zalo");
		expect(zalo.tagName).toBe("A");
		expect(zalo).toHaveAttribute("href", "https://zalo.me/0900000000");
		expect(zalo).toHaveAttribute("target", "_blank");
		expect(zalo).toHaveAttribute("rel", "noopener noreferrer");
		// its name says where it goes, and that it leaves the page
		expect(zalo).toHaveAccessibleName("Nhắn Zalo cho quán (mở trong thẻ mới)");
	});
	it("the phone is a tel: link with the number as people read it", () => {
		show({ contact: FULL });
		const phone = screen.getByTestId("shop-contact-phone");
		expect(phone).toHaveAttribute("href", "tel:0900000000");
		expect(phone).not.toHaveAttribute("target");
		expect(phone).toHaveTextContent("Gọi quán 0900 000 000");
	});
	it("the website link goes back to the shop's site in this tab, without a referrer", () => {
		show({ contact: FULL });
		const website = screen.getByTestId("shop-contact-website");
		expect(website).toHaveAttribute("href", "https://example.com/");
		expect(website).not.toHaveAttribute("target");
		expect(website).toHaveAttribute("rel", "noopener noreferrer");
		expect(website).toHaveTextContent("Về trang của quán");
	});
	it("says the same in English", () => {
		show({ contact: FULL }, "en");
		expect(screen.getByTestId("shop-contact-zalo")).toHaveAccessibleName(
			"Message the shop on Zalo (opens in a new tab)",
		);
		expect(screen.getByTestId("shop-contact-phone")).toHaveTextContent(
			"Call the shop 0900 000 000",
		);
		expect(screen.getByTestId("shop-contact-website")).toHaveTextContent(
			"Back to the shop's website",
		);
	});

	it("every link that opens a new tab carries noopener and noreferrer (security)", () => {
		const { container } = show({ contact: FULL });
		const blank = [...container.querySelectorAll('a[target="_blank"]')];
		expect(blank).toHaveLength(1);
		for (const link of blank) {
			const rel = (link.getAttribute("rel") ?? "").split(" ");
			expect(rel).toContain("noopener");
			expect(rel).toContain("noreferrer");
		}
		// and nothing but links: no form, no frame, no image, no script asks another host for anything
		expect(
			container.querySelectorAll("form, iframe, img, script, link, object"),
		).toHaveLength(0);
	});
	it("never draws an address the rules refuse (security: a value that slipped past the build)", () => {
		const { container } = show({
			contact: {
				zalo: "javascript:alert(1)",
				phone: "0900000000;javascript:alert(1)",
				website: "data:text/html,<script>alert(1)</script>",
			},
		});
		expect(container).toBeEmptyDOMElement();
	});
	it("draws the valid fields and leaves a wrong one out (security: a chat on another host, a site on http)", () => {
		const { container } = show({
			contact: {
				zalo: "https://example.com/0900000000",
				phone: "0900000000",
				website: "http://example.com/",
			},
		});
		const hrefs = [...container.querySelectorAll("a")].map((link) =>
			link.getAttribute("href"),
		);
		expect(hrefs).toEqual(["tel:0900000000"]);
	});

	// equivalence partitioning of the hours
	it.each([
		["later today", "2026-12-10T14:30:00Z", "Mở lại lúc 21:30 hôm nay"],
		["tomorrow", "2026-12-11T00:00:00Z", "Mở lại lúc 07:00 ngày mai"],
		["in three days", "2026-12-13T00:00:00Z", "Mở lại lúc 07:00 13/12/2026"],
	])(
		"tells the next opening the refusal carries: %s",
		(_name, opensAt, words) => {
			show({ contact: FULL, hours: { opensAt, closesAt: null } });
			const line = screen.getByTestId("shop-contact-hours");
			expect(line).toHaveTextContent(words);
			expect(line).toHaveAttribute("data-hours", "reopens");
		},
	);
	it("tells until when the shop is open while it only takes no web delivery", () => {
		show({
			contact: FULL,
			hours: { opensAt: null, closesAt: "2026-12-10T15:00:00Z" },
		});
		const line = screen.getByTestId("shop-contact-hours");
		expect(line).toHaveTextContent("Quán đang mở cửa đến 22:00");
		expect(line).toHaveAttribute("data-hours", "open_until");
	});
	it.each([
		["a refusal without hours", null],
		["hours that tell nothing", { opensAt: null, closesAt: null }],
		[
			"a next opening that has passed (a page left open)",
			{ opensAt: "2026-12-10T12:00:00Z", closesAt: null },
		],
	])("tells no hours for %s", (_name, hours) => {
		show({ contact: FULL, hours });
		expect(screen.queryByTestId("shop-contact-hours")).not.toBeInTheDocument();
		expect(screen.getByTestId("shop-contact-zalo")).toBeInTheDocument();
	});
	it("says the hours in English", () => {
		show(
			{
				contact: FULL,
				hours: { opensAt: "2026-12-11T00:00:00Z", closesAt: null },
			},
			"en",
		);
		expect(screen.getByTestId("shop-contact-hours")).toHaveTextContent(
			"Opens again at 07:00 tomorrow",
		);
	});

	it("leaves the phone out where the screen already offers the store's own number", () => {
		show({ contact: FULL, phone: false });
		expect(screen.queryByTestId("shop-contact-phone")).not.toBeInTheDocument();
		expect(screen.getByTestId("shop-contact-zalo")).toBeInTheDocument();
		expect(screen.getByTestId("shop-contact-website")).toBeInTheDocument();
	});
	it("with only a phone, and the phone left out, draws nothing", () => {
		const { container } = show({
			contact: { ...NO_CONTACT, phone: "0900000000" },
			phone: false,
		});
		expect(container).toBeEmptyDOMElement();
	});
	it("the Zalo button is the screen's action on the landing and one step among others in a problem", () => {
		const first = show({ contact: FULL });
		expect(screen.getByTestId("shop-contact-zalo").className).toContain(
			"bg-accent",
		);
		first.unmount();
		show({ contact: FULL, tone: "secondary" });
		expect(screen.getByTestId("shop-contact-zalo").className).not.toContain(
			"bg-accent",
		);
	});
});
