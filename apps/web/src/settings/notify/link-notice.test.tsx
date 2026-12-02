// Test design (ISTQB, #109, FR-NOT-10): the notice a member reads before linking is the one the CLI prints and the
// bot sends. Equivalence classes over the three channels the app links (Zalo Bot, Telegram, e-mail, whose provider
// from the app is always Brevo, as start_channel_link records), both languages (Vietnamese shows the notice alone,
// English adds a gloss and keeps the notice in Vietnamese), and security cases: markup and a placeholder in a tenant
// name stay text and never become elements or a filled placeholder.
import { renderNotice } from "@fnb/notify/render";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../../i18n";
import { LinkNotice, linkNoticeText } from "./link-notice";

function shown(
	language: "vi" | "en",
	tenantName: string,
	channel: "zalo_bot" | "telegram" | "email",
) {
	return render(
		<I18nProvider language={language} onLanguageChange={() => undefined}>
			<LinkNotice tenantName={tenantName} channel={channel} />
		</I18nProvider>,
	);
}

describe("the link notice", () => {
	it.each([
		["zalo_bot", "zalo_bot"],
		["telegram", "telegram"],
		["email", "brevo"],
	] as const)(
		"for %s equals the CLI's renderNotice with provider %s",
		(channel, provider) => {
			expect(linkNoticeText("Cửa hàng mẫu", channel)).toBe(
				renderNotice({
					tenantName: "Cửa hàng mẫu",
					channelKind: channel,
					provider,
				}),
			);
		},
	);

	it("shows exactly that text in Vietnamese, and no gloss", () => {
		const view = shown("vi", "Cửa hàng mẫu", "zalo_bot");
		expect(screen.getByTestId("notify-link-notice-text").textContent).toBe(
			linkNoticeText("Cửa hàng mẫu", "zalo_bot"),
		);
		expect(
			screen.getByTestId("notify-link-notice-text").getAttribute("lang"),
		).toBe("vi");
		expect(screen.queryByTestId("notify-link-notice-gloss")).toBeNull();
		view.unmount();
	});

	it("keeps the Vietnamese notice in English and adds an English gloss", () => {
		shown("en", "Cửa hàng mẫu", "email");
		expect(screen.getByTestId("notify-link-notice-text").textContent).toContain(
			"Brevo",
		);
		expect(
			screen.getByTestId("notify-link-notice-gloss").textContent,
		).toContain("Cửa hàng mẫu");
	});

	it("leaves markup and a placeholder in the tenant name as text", () => {
		const { container } = shown(
			"vi",
			"<img src=x onerror=alert(1)> {kênh}",
			"zalo_bot",
		);
		expect(container.querySelector("img")).toBeNull();
		expect(screen.getByTestId("notify-link-notice-text").textContent).toContain(
			"<img src=x onerror=alert(1)> {kênh}",
		);
	});
});
