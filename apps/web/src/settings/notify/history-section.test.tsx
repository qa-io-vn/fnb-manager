import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StoreRow } from "../../data/row-source";
import { I18nProvider } from "../../i18n";
import { HistorySection } from "./history-section";
import type { LogMessage, NotifySource } from "./source";

// web:unit/history-section store names (ADR-081 and the review of 2026-12-01, #13): Cảnh báo's message log shows a
// message sent before a store was renamed with the store's name now, a closed store's too, and keeps a message that
// already names the store as it is now (#6). Techniques: equivalence partitions of the store a message names (open and
// renamed, closed and renamed, not renamed); the closed stores given or not (the open list stands in).

vi.mock("../../state/tenant-scope", () => ({
	useReadyTenantScope: () => ({
		tenant: { id: "33333333-3333-4333-8333-333333333333" },
	}),
}));

const OPEN: StoreRow = {
	id: "55555555-5555-4555-8555-000000000001",
	tenantId: "33333333-3333-4333-8333-333333333333",
	name: "Nhà Mới Bờ Hồ",
	posName: "Bờ Hồ",
	displayName: "Nhà Mới Bờ Hồ",
	code: null,
	timeZone: "Asia/Ho_Chi_Minh",
	businessDayStartMinutes: 0,
	posAccountId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
};

function message(id: string, body: string): LogMessage {
	return {
		id,
		kind: "alert",
		channel: "zalo_bot",
		channelId: null,
		status: "sent",
		decision: null,
		holdReason: null,
		notBefore: null,
		sentAt: "2026-11-30T01:00:00Z",
		createdAt: "2026-11-30T01:00:00Z",
		body,
		bodyVisible: true,
		resendOf: null,
		lastErrorCode: null,
	} as LogMessage;
}

function source(messages: LogMessage[]): NotifySource {
	return {
		kind: "demo",
		alertHistory: async () => [],
		messageLog: async (_tenant: string, page: number) =>
			page === 0 ? messages : [],
	} as unknown as NotifySource;
}

function renderLog(
	messages: LogMessage[],
	namedStores?: readonly { id: string; name: string; posName?: string }[],
) {
	render(
		<I18nProvider language="vi" onLanguageChange={() => undefined}>
			<QueryClientProvider
				client={
					new QueryClient({ defaultOptions: { queries: { retry: false } } })
				}
			>
				<HistorySection
					source={source(messages)}
					stores={[OPEN]}
					{...(namedStores === undefined ? {} : { namedStores })}
					unlimitedManager={false}
					formatInstant={(iso) => iso}
				/>
			</QueryClientProvider>
		</I18nProvider>,
	);
}

describe("Cảnh báo's message log and the store names", () => {
	it("shows old messages with the names now, a closed store's too, and keeps a new message as it is", async () => {
		renderLog(
			[
				message("m1", "Doanh thu Bờ Hồ giảm"),
				message("m2", "Chi nhánh Q9 chưa đồng bộ"),
				message("m3", "Nhà Mới Bờ Hồ: doanh thu tăng"),
			],
			[
				{ id: OPEN.id, name: OPEN.name, posName: "Bờ Hồ" },
				{
					id: "55555555-5555-4555-8555-000000000009",
					name: "Kho cũ",
					posName: "Chi nhánh Q9",
				},
			],
		);
		const rows = await screen.findAllByTestId("notify-message");
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining("Doanh thu Nhà Mới Bờ Hồ giảm"),
			expect.stringContaining("Kho cũ chưa đồng bộ"),
			expect.stringContaining("Nhà Mới Bờ Hồ: doanh thu tăng"),
		]);
		for (const row of rows) {
			expect(row).not.toHaveTextContent("Nhà Mới Nhà Mới");
			expect(row).not.toHaveTextContent("Chi nhánh Q9");
		}
	});

	it("uses the open stores when no closed store is given", async () => {
		renderLog([message("m1", "Doanh thu Bờ Hồ giảm")]);
		expect(await screen.findByTestId("notify-message")).toHaveTextContent(
			"Doanh thu Nhà Mới Bờ Hồ giảm",
		);
	});
});
