import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Freshness, RowSource, TenantRow } from "../data/row-source";
import { renderWithLanguage } from "../test/render";
import {
	isOpeningHour,
	STALE_AFTER_MINUTES,
	StaleDataBanner,
	staleStateOf,
} from "./stale-data-banner";

const mode = vi.hoisted(() => ({ value: "live" as "live" | "demo" }));
vi.mock("../app-mode/app-mode", () => ({
	useAppMode: () => ({ mode: mode.value }),
}));

const ZONE = "Asia/Ho_Chi_Minh";
const tenMorning = new Date("2026-12-02T03:00:00.000Z");
const minutesBefore = (instant: Date, minutes: number) =>
	new Date(instant.getTime() - minutes * 60_000);
const synced = (finishedAt: Date): Freshness => ({
	kind: "synced",
	finishedAt,
});

const tenant: TenantRow = {
	id: "aaaaaaaa-0000-4000-8000-000000000001",
	name: "Tenant",
	currencyCode: "VND",
	timeZone: ZONE,
	countryCode: "VN",
};

describe("staleStateOf with a fixed clock", () => {
	it("is fresh exactly at the threshold and stale one minute after (boundary)", () => {
		expect(
			staleStateOf({
				freshness: synced(minutesBefore(tenMorning, STALE_AFTER_MINUTES)),
				failed: false,
				now: tenMorning,
				timeZone: ZONE,
			}),
		).toEqual({ kind: "fresh" });
		const finishedAt = minutesBefore(tenMorning, STALE_AFTER_MINUTES + 1);
		expect(
			staleStateOf({
				freshness: synced(finishedAt),
				failed: false,
				now: tenMorning,
				timeZone: ZONE,
			}),
		).toEqual({ kind: "stale", finishedAt });
	});

	it("stays quiet outside opening hours however old the data", () => {
		const night = new Date("2026-12-02T17:30:00.000Z");
		expect(
			staleStateOf({
				freshness: synced(minutesBefore(night, 600)),
				failed: false,
				now: night,
				timeZone: ZONE,
			}),
		).toEqual({ kind: "fresh" });
	});

	it("opening hours run from 07:00 to before 22:00 local time", () => {
		expect(isOpeningHour(new Date("2026-12-01T23:59:00.000Z"), ZONE)).toBe(
			false,
		);
		expect(isOpeningHour(new Date("2026-12-02T00:00:00.000Z"), ZONE)).toBe(
			true,
		);
		expect(isOpeningHour(new Date("2026-12-02T14:59:00.000Z"), ZONE)).toBe(
			true,
		);
		expect(isOpeningHour(new Date("2026-12-02T15:00:00.000Z"), ZONE)).toBe(
			false,
		);
	});

	it("reports an unreachable project at any hour", () => {
		const night = new Date("2026-12-02T17:30:00.000Z");
		expect(
			staleStateOf({
				freshness: undefined,
				failed: true,
				now: night,
				timeZone: ZONE,
			}),
		).toEqual({ kind: "unreachable" });
	});

	it("reports a tenant never synced, and never flags sample data", () => {
		expect(
			staleStateOf({
				freshness: { kind: "never" },
				failed: false,
				now: tenMorning,
				timeZone: ZONE,
			}),
		).toEqual({ kind: "never" });
		expect(
			staleStateOf({
				freshness: { kind: "sample" },
				failed: false,
				now: tenMorning,
				timeZone: ZONE,
			}),
		).toEqual({ kind: "fresh" });
	});
});

function sourceWith(freshness: () => Promise<Freshness>): RowSource {
	return { kind: "test", freshness } as unknown as RowSource;
}

function renderBanner(source: RowSource, now: Date) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return renderWithLanguage(
		<QueryClientProvider client={client}>
			<StaleDataBanner source={source} tenant={tenant} now={() => now} />
		</QueryClientProvider>,
	);
}

describe("StaleDataBanner", () => {
	it("shows the freshness stamp when the newest sync is too old", async () => {
		mode.value = "live";
		renderBanner(
			sourceWith(async () => synced(minutesBefore(tenMorning, 120))),
			tenMorning,
		);
		const banner = await screen.findByTestId("stale-data-banner");
		expect(banner).toHaveAttribute("role", "status");
		expect(banner).toHaveTextContent("Dữ liệu chưa được cập nhật từ 08:00.");
	});

	it("names the day when the newest sync was on an earlier day", async () => {
		mode.value = "live";
		renderBanner(
			sourceWith(async () => synced(new Date("2026-12-01T13:00:00.000Z"))),
			tenMorning,
		);
		expect(await screen.findByTestId("stale-data-banner")).toHaveTextContent(
			/20:00 ngày/,
		);
	});

	it("disappears when the data is fresh", async () => {
		mode.value = "live";
		const freshness = vi.fn(async () => synced(minutesBefore(tenMorning, 10)));
		renderBanner(sourceWith(freshness), tenMorning);
		await waitFor(() => expect(freshness).toHaveBeenCalled());
		expect(screen.queryByTestId("stale-data-banner")).toBeNull();
	});

	it("tells the user when the project cannot be reached", async () => {
		mode.value = "live";
		renderBanner(
			sourceWith(async () => {
				throw new Error("offline");
			}),
			tenMorning,
		);
		expect(await screen.findByTestId("stale-data-banner")).toHaveTextContent(
			"Không kết nối được máy chủ",
		);
	});

	it("never shows in the demo", async () => {
		mode.value = "demo";
		const freshness = vi.fn(async () => synced(minutesBefore(tenMorning, 500)));
		renderBanner(sourceWith(freshness), tenMorning);
		await waitFor(() => expect(freshness).toHaveBeenCalled());
		expect(screen.queryByTestId("stale-data-banner")).toBeNull();
	});
});
