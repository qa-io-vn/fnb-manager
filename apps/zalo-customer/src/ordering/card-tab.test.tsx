import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CARD_PATH, CODE_PATH, ZALO_CARD_PATH } from "../loyalty-paths";
import { setSearch } from "../test/render-app";
import { renderOrderingApp } from "../test/render-ordering";

// Component integration of B6 in the ordering build: the owner's one stamp card is the phone programme's.
// - Tích điểm and every "Mã thành viên" open the programme's card and code (the code the staff app reads: fnb-member,
//   6 digits), for a member; a visitor is asked to join (equivalence partitions: member, visitor);
// - the stamp card of the Zalo account (stamp_card_settings.enabled): on, a row under the programme's card opens it
//   with its own code; off, nothing of it shows (no home strip, no row), and its path says so with a way to the
//   programme's card (decision table: on/off x home, Tích điểm, its path);
// - security: the programme's code screen never shows the Zalo card's 8-digit code nor its fnb-stamp payload.

function tab(label: string) {
	fireEvent.click(within(screen.getByRole("navigation")).getByText(label));
}

describe("Tích điểm of the ordering build (B6)", () => {
	it("is the programme's card for a member, whose Mã thành viên is the programme's 6-digit code", async () => {
		// the store's QR opens its page and links the store the code is for
		renderOrderingApp({
			search: "?store=mau-1&src=qr",
			settings: { member: true },
		});
		await screen.findByTestId("store");
		tab("Tích điểm");
		const wallet = await screen.findByTestId("wallet");
		expect(within(wallet).getByTestId("points")).toBeInTheDocument();
		fireEvent.click(
			within(wallet).getByRole("button", { name: "Mã thành viên" }),
		);
		await screen.findByTestId("member-code-screen");
		const code = await screen.findByTestId("member-code");
		expect(code.textContent?.replace(/\s/g, "")).toMatch(/^\d{6}$/);
		expect(screen.queryByTestId("stamp-number")).toBeNull();
		expect(document.body.innerHTML).not.toContain("fnb-stamp:");
	});

	it("asks a visitor to join, and keeps the Zalo account's card a row away while it is on", async () => {
		renderOrderingApp();
		await screen.findByTestId("home");
		tab("Tích điểm");
		expect(await screen.findByTestId("join-prompt")).toBeInTheDocument();
		fireEvent.click(await screen.findByTestId("zalo-card-link"));
		expect(await screen.findByTestId("stamp-count")).toHaveTextContent(
			"0/9 dấu",
		);
		// that card's own code (C20) is the 8-digit one, on a path of its own
		fireEvent.click(screen.getByTestId("wallet-code"));
		expect(await screen.findByTestId("stamp-number")).toHaveTextContent(
			/^\d{4} \d{4}$/,
		);
	});

	it("shows nothing of the Zalo account's card when the brand switched it off", async () => {
		renderOrderingApp({ settings: { stampCard: false } });
		await screen.findByTestId("home");
		await waitFor(() =>
			expect(screen.getByTestId("hero-line")).toHaveAttribute(
				"data-line",
				"ordering.heroLine",
			),
		);
		expect(screen.queryByTestId("loyalty-strip")).toBeNull();
		tab("Tích điểm");
		await screen.findByTestId("join-prompt");
		// the card's answer came back (enabled false) before the row would show
		await waitFor(() =>
			expect(screen.queryByTestId("zalo-card-link")).toBeNull(),
		);
	});

	it("says the Zalo account's card is off on its own path and opens the programme's card", async () => {
		renderOrderingApp({
			search: `?route=${ZALO_CARD_PATH}`,
			settings: { stampCard: false, member: true },
		});
		const off = await screen.findByTestId("stamp-screen");
		// the address keeps ?route= only to open the screen: a tap from it goes where it says
		setSearch("");
		expect(off).toHaveAttribute("data-enabled", "false");
		expect(off).toHaveTextContent(
			"Quán không dùng thẻ tích dấu theo tài khoản Zalo.",
		);
		fireEvent.click(within(off).getByTestId("stamps-off-card"));
		expect(await screen.findByTestId("wallet")).toBeInTheDocument();
	});

	it("opens the programme's code from Tôi → Mã thành viên", async () => {
		// the store's QR opens its page and links the store the code is for
		renderOrderingApp({
			search: "?store=mau-1&src=qr",
			settings: { member: true },
		});
		await screen.findByTestId("store");
		tab("Tôi");
		fireEvent.click(
			(await screen.findAllByTestId("account-row")).find(
				(row) => row.getAttribute("data-row") === "code",
			) as HTMLElement,
		);
		expect(await screen.findByTestId("member-code")).toBeInTheDocument();
		expect(screen.queryByTestId("stamp-number")).toBeNull();
	});

	it("keeps the two paths the loyalty build uses", () => {
		expect(CARD_PATH).toBe("/the-thanh-vien");
		expect(CODE_PATH).toBe("/ma-thanh-vien");
	});
});
