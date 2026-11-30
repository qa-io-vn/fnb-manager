import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { DeliverySettingsPage } from "./delivery-settings-page";

// counter:component/delivery-settings-page (Quản lý → Thực đơn và giá → Giao hàng, ADR-078), against a fake of the
// tables' PostgREST answers:
// - use case: the switch "Nhận đơn giao hàng" writes the store's order types; a zone is added (the exact row sent:
//   the tenant, the store, the trimmed name and areas, the fee, never-free as null, the minimum, the minutes, active,
//   its place), edited, switched off and on;
// - decision table of the warnings: on without an active zone → "Khách chưa thấy giao hàng: thêm hoặc bật một khu vực";
//   on without the counter among the store's ways to pay → "Khách chưa đặt được đơn giao hàng…"; both; none while off;
// - the owner's wording in the list: a fee of 0 is "Miễn phí giao" with no "Miễn phí giao từ"; a minimum of 0 none;
// - boundary values in the form: the name of 61 and the fee of 1.5 and 4 minutes refused under their fields, the first
//   focused, nothing sent, a refusal gone once its field changes; a name an active zone holds refused before the server's 23505;
// - the server's refusals in words: an update RLS skipped (no row) as the scope, 23505, 23514; the store's only order
//   type kept on;
// - error guessing (security): a zone name and areas with markup shown as text.

const STORE = "11111111-0000-4000-8000-00000000000a";
const TENANT = "22222222-0000-4000-8000-00000000000b";
const MARKUP = '<img src=x onerror="alert(1)">';

interface Zone {
	id: string;
	name: string;
	area_names: string[];
	fee: number;
	free_from: number | null;
	min_order: number;
	eta_minutes: number;
	active: boolean;
	sort_order: number;
}

type Op = readonly [string, ...unknown[]];

const db = vi.hoisted(() => ({
	orderTypes: null as string[] | null,
	paymentMethods: ["counter"] as string[],
	zones: [] as Zone[],
	writes: [] as { table: string; ops: Op[] }[],
	/** the next write's answer instead of the fake table's: an error, or no row (RLS) */
	fail: null as null | { code: string; message: string } | "no-row",
	toasts: [] as string[],
	client: null as unknown,
}));

function answer(table: string, ops: Op[]): { data: unknown; error: unknown } {
	const kind = ops.find(([op]) => op === "insert" || op === "update");
	if (kind !== undefined) {
		db.writes.push({ table, ops });
		const failure = db.fail;
		db.fail = null;
		if (failure === "no-row") return { data: [], error: null };
		if (failure !== null) return { data: null, error: failure };
	}
	if (table === "store_ordering_settings") {
		if (kind?.[0] === "update") {
			const change = kind[1] as { order_types: string[] };
			db.orderTypes = change.order_types;
			return { data: [{ order_types: db.orderTypes }], error: null };
		}
		return {
			data:
				db.orderTypes === null
					? null
					: { order_types: db.orderTypes, payment_methods: db.paymentMethods },
			error: null,
		};
	}
	if (kind?.[0] === "insert") {
		const row = kind[1] as Omit<Zone, "id">;
		const zone = { ...row, id: `zone-${db.zones.length + 1}` } as Zone;
		db.zones.push(zone);
		return { data: [zone], error: null };
	}
	if (kind?.[0] === "update") {
		const id = ops.find(([op, column]) => op === "eq" && column === "id")?.[2];
		const zone = db.zones.find((each) => each.id === id);
		if (zone === undefined) return { data: [], error: null };
		Object.assign(zone, kind[1]);
		return { data: [zone], error: null };
	}
	return {
		data: [...db.zones].sort((a, b) => a.sort_order - b.sort_order),
		error: null,
	};
}

function builder(table: string) {
	const ops: Op[] = [];
	const step =
		(name: string) =>
		(...args: unknown[]) => {
			ops.push([name, ...args]);
			return chain;
		};
	const chain = {
		select: step("select"),
		eq: step("eq"),
		order: step("order"),
		maybeSingle: step("maybeSingle"),
		insert: step("insert"),
		update: step("update"),
		// biome-ignore lint/suspicious/noThenProperty: a fake of PostgREST's awaitable query builder
		then: (
			resolve: (value: unknown) => unknown,
			reject: (error: unknown) => unknown,
		) => Promise.resolve(answer(table, ops)).then(resolve, reject),
	};
	return chain;
}

db.client = { from: builder };

vi.mock("../lib/session", () => ({
	useSession: () => ({ client: db.client }),
	useMember: () => ({
		member: {
			display_name: "Quản lý mẫu",
			role: "manager",
			stores: [],
			store_ids: [STORE],
			tenant_id: TENANT,
		},
		userId: "u",
	}),
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: STORE, name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({
		show: (text: string) => {
			db.toasts.push(text);
		},
	}),
}));

function zone(overrides: Partial<Zone> = {}): Zone {
	return {
		id: "zone-a",
		name: "Phường Mẫu 1",
		area_names: ["Phố Mẫu", "Ngõ Mẫu 12"],
		fee: 15_000,
		free_from: 200_000,
		min_order: 50_000,
		eta_minutes: 30,
		active: true,
		sort_order: 0,
		...overrides,
	};
}

async function open() {
	render(
		<I18nProvider language="vi" catalogs={catalogs}>
			<MemoryRouter>
				<DeliverySettingsPage />
			</MemoryRouter>
		</I18nProvider>,
	);
	return await screen.findByTestId("delivery-settings");
}

function rows(): HTMLElement[] {
	return screen.queryAllByTestId("zone-row");
}

beforeEach(() => {
	db.orderTypes = ["table", "takeaway", "delivery"];
	db.paymentMethods = ["counter"];
	db.zones = [];
	db.writes = [];
	db.fail = null;
	db.toasts = [];
});

afterEach(cleanup);

describe("Quản lý → Giao hàng", () => {
	it("shows the switch on, the warning while no zone is on, and each zone's terms in the owner's words", async () => {
		db.zones = [
			zone({
				id: "free",
				name: "Khu miễn phí",
				fee: 0,
				free_from: 200_000,
				min_order: 0,
				sort_order: 0,
			}),
			zone({ id: "paid", name: "Khu có phí", sort_order: 1 }),
			zone({ id: "off", name: "Khu tắt", active: false, sort_order: 2 }),
		];
		await open();
		expect(screen.getByTestId("delivery-switch")).toBeChecked();
		expect(
			screen.getByRole("switch", { name: "Nhận đơn giao hàng" }),
		).toBeChecked();
		expect(screen.getByTestId("delivery-switch-state")).toHaveTextContent(
			"Đang nhận đơn giao hàng.",
		);
		expect(screen.queryByTestId("delivery-no-zone")).toBeNull();
		const [free, paid, off] = rows();
		expect(
			within(free as HTMLElement).getByTestId("zone-terms"),
		).toHaveTextContent(/^Miễn phí giao · ~30 phút$/);
		expect(
			within(paid as HTMLElement).getByTestId("zone-terms"),
		).toHaveTextContent(
			"Phí giao 15.000đ · Miễn phí giao từ 200.000đ · Đơn tối thiểu 50.000đ · ~30 phút",
		);
		expect(
			within(paid as HTMLElement).getByTestId("zone-areas"),
		).toHaveTextContent("Phố Mẫu, Ngõ Mẫu 12");
		expect(
			within(paid as HTMLElement).getByTestId("zone-state"),
		).toHaveTextContent("Đang bật");
		expect(
			within(off as HTMLElement).getByTestId("zone-state"),
		).toHaveTextContent("Đã tắt");
		expect(
			within(off as HTMLElement).getByRole("button", {
				name: "Bật khu vực Khu tắt",
			}),
		).toBeInTheDocument();
	});

	it("warns that customers see no delivery while it is on without an active zone, and not while it is off", async () => {
		db.zones = [zone({ active: false })];
		await open();
		expect(screen.getByTestId("delivery-no-zone")).toHaveTextContent(
			"Khách chưa thấy giao hàng: thêm hoặc bật một khu vực.",
		);
		cleanup();
		db.orderTypes = ["table", "takeaway"];
		await open();
		expect(screen.queryByTestId("delivery-no-zone")).toBeNull();
		expect(screen.getByTestId("delivery-switch")).not.toBeChecked();
		expect(screen.getByTestId("delivery-switch-state")).toHaveTextContent(
			"Chưa nhận đơn giao hàng.",
		);
	});

	it("warns that customers cannot order deliveries while the store does not take payment at the counter, beside the zone warning", async () => {
		db.paymentMethods = ["vietqr"];
		db.zones = [zone()];
		await open();
		expect(screen.getByTestId("delivery-no-counter-payment")).toHaveTextContent(
			"Khách chưa đặt được đơn giao hàng: cửa hàng chưa nhận trả tiền tại quầy, mà đơn giao hàng trả tiền khi nhận.",
		);
		expect(screen.queryByTestId("delivery-no-zone")).toBeNull();
		cleanup();
		// both at once: no zone on and no counter way to pay
		db.zones = [zone({ active: false })];
		await open();
		expect(screen.getByTestId("delivery-no-zone")).toBeInTheDocument();
		expect(
			screen.getByTestId("delivery-no-counter-payment"),
		).toBeInTheDocument();
		cleanup();
		// delivery off: nothing to warn about
		db.orderTypes = ["table", "takeaway"];
		await open();
		expect(screen.queryByTestId("delivery-no-counter-payment")).toBeNull();
		expect(screen.queryByTestId("delivery-no-zone")).toBeNull();
	});

	it("switches delivery on and off by the store's order types, and says when RLS wrote nothing", async () => {
		db.orderTypes = ["table", "takeaway"];
		await open();
		fireEvent.click(screen.getByTestId("delivery-switch"));
		await waitFor(() =>
			expect(screen.getByTestId("delivery-switch")).toBeChecked(),
		);
		expect(db.writes[0]?.ops[0]).toEqual([
			"update",
			{ order_types: ["table", "takeaway", "delivery"] },
		]);
		expect(db.writes[0]?.ops).toContainEqual(["eq", "store_id", STORE]);
		expect(db.toasts).toEqual(["Đã bật nhận đơn giao hàng."]);
		// on with no zone: the warning
		expect(screen.getByTestId("delivery-no-zone")).toBeInTheDocument();

		db.fail = "no-row";
		fireEvent.click(screen.getByTestId("delivery-switch"));
		expect(
			await screen.findByTestId("delivery-settings-message"),
		).toHaveTextContent("Bạn không quản lý cửa hàng này nên không lưu được.");
		expect(screen.getByTestId("delivery-switch")).toBeChecked();
	});

	it("keeps delivery on when it is the store's only order type", async () => {
		db.orderTypes = ["delivery"];
		db.zones = [zone()];
		await open();
		fireEvent.click(screen.getByTestId("delivery-switch"));
		expect(
			await screen.findByTestId("delivery-settings-message"),
		).toHaveTextContent(
			"Giao hàng là loại đơn duy nhất của cửa hàng nên không tắt được.",
		);
		expect(db.writes).toEqual([]);
	});

	it("refuses each field in words under it, the first focused, and sends nothing", async () => {
		await open();
		fireEvent.click(screen.getByTestId("zone-add"));
		const form = screen.getByTestId("zone-form");
		const name = within(form).getByLabelText("Tên khu vực");
		fireEvent.change(name, { target: { value: "N".repeat(61) } });
		fireEvent.change(within(form).getByLabelText("Phí giao (đồng)"), {
			target: { value: "1.5" },
		});
		fireEvent.change(within(form).getByLabelText("Thời gian giao (phút)"), {
			target: { value: "4" },
		});
		fireEvent.click(within(form).getByTestId("zone-save"));
		await waitFor(() =>
			expect(within(form).getByTestId("zone-name-error")).toHaveTextContent(
				"Tên khu vực có 1 đến 60 ký tự, trên một dòng.",
			),
		);
		expect(within(form).getByTestId("zone-areas-error")).toHaveTextContent(
			"Ghi từ 1 đến 50 nơi giao, mỗi dòng một nơi.",
		);
		expect(within(form).getByTestId("zone-fee-error")).toHaveTextContent(
			"Phí giao là số đồng tròn từ 0 đến 1.000.000.",
		);
		expect(within(form).getByTestId("zone-eta-error")).toHaveTextContent(
			"Thời gian giao là số phút từ 5 đến 240.",
		);
		expect(name).toHaveAttribute("aria-invalid", "true");
		expect(name).toHaveAccessibleDescription(
			/Tối đa 60 ký tự.*Tên khu vực có 1 đến 60 ký tự/,
		);
		expect(name).toHaveFocus();
		expect(db.writes).toEqual([]);
		// a field changed since: its refusal goes, the others stay until the next save
		fireEvent.change(name, { target: { value: "Phường Mẫu 3" } });
		expect(within(form).queryByTestId("zone-name-error")).toBeNull();
		expect(name).toHaveAttribute("aria-invalid", "false");
		expect(within(form).getByTestId("zone-fee-error")).toBeInTheDocument();
	});

	it("adds a free zone with the exact row the table takes, then lists it as 'Miễn phí giao'", async () => {
		db.zones = [zone({ sort_order: 3 })];
		await open();
		fireEvent.click(screen.getByTestId("zone-add"));
		const form = screen.getByTestId("zone-form");
		fireEvent.change(within(form).getByLabelText("Tên khu vực"), {
			target: { value: `  Khu ${MARKUP} ` },
		});
		fireEvent.change(within(form).getByLabelText("Các nơi giao tới"), {
			target: { value: ` Phố ${MARKUP} \n\nNgõ Mẫu 3\n` },
		});
		fireEvent.change(within(form).getByLabelText("Phí giao (đồng)"), {
			target: { value: "0" },
		});
		fireEvent.change(within(form).getByLabelText("Đơn tối thiểu (đồng)"), {
			target: { value: "" },
		});
		fireEvent.change(within(form).getByLabelText("Thời gian giao (phút)"), {
			target: { value: "240" },
		});
		fireEvent.click(within(form).getByTestId("zone-save"));
		await waitFor(() => expect(db.writes).toHaveLength(1));
		expect(db.writes[0]?.table).toBe("delivery_zones");
		expect(db.writes[0]?.ops[0]).toEqual([
			"insert",
			{
				tenant_id: TENANT,
				store_id: STORE,
				name: `Khu ${MARKUP}`,
				area_names: [`Phố ${MARKUP}`, "Ngõ Mẫu 3"],
				fee: 0,
				free_from: null,
				min_order: 0,
				eta_minutes: 240,
				active: true,
				sort_order: 4,
			},
		]);
		await waitFor(() => expect(rows()).toHaveLength(2));
		expect(screen.queryByTestId("zone-form")).toBeNull();
		expect(db.toasts).toEqual([`Đã lưu khu vực Khu ${MARKUP}.`]);
		const added = rows()[1] as HTMLElement;
		expect(within(added).getByTestId("zone-name")).toHaveTextContent(
			`Khu ${MARKUP}`,
		);
		expect(within(added).getByTestId("zone-terms")).toHaveTextContent(
			/^Miễn phí giao · ~240 phút$/,
		);
		expect(added.querySelector("img")).toBeNull();
	});

	it("refuses a name an active zone holds before the server, and says the server's 23505 and 23514", async () => {
		db.zones = [zone()];
		await open();
		fireEvent.click(screen.getByTestId("zone-add"));
		const form = screen.getByTestId("zone-form");
		fireEvent.change(within(form).getByLabelText("Tên khu vực"), {
			target: { value: "PHƯỜNG MẪU 1" },
		});
		fireEvent.change(within(form).getByLabelText("Các nơi giao tới"), {
			target: { value: "Nơi khác" },
		});
		fireEvent.click(within(form).getByTestId("zone-save"));
		expect(
			await within(form).findByTestId("zone-name-error"),
		).toHaveTextContent("Đã có khu vực đang bật cùng tên. Đặt tên khác.");
		expect(db.writes).toEqual([]);

		fireEvent.change(within(form).getByLabelText("Tên khu vực"), {
			target: { value: "Phường Mẫu 2" },
		});
		db.fail = { code: "23505", message: "duplicate key" };
		fireEvent.click(within(form).getByTestId("zone-save"));
		expect(
			await screen.findByTestId("delivery-settings-message"),
		).toHaveTextContent(
			"Đã có khu vực đang bật cùng tên. Đặt tên khác hoặc tắt khu vực kia.",
		);
		expect(screen.getByTestId("zone-form")).toBeInTheDocument();

		db.fail = { code: "23514", message: "check" };
		fireEvent.click(within(form).getByTestId("zone-save"));
		await waitFor(() =>
			expect(screen.getByTestId("delivery-settings-message")).toHaveTextContent(
				"Máy chủ không nhận giá trị này. Kiểm tra lại các ô.",
			),
		);
	});

	it("edits a zone in place and switches it off and on, refusing to switch on a name another active zone holds", async () => {
		db.zones = [
			zone(),
			zone({ id: "twin", name: "phường mẫu 1", active: false, sort_order: 1 }),
		];
		await open();
		fireEvent.click(
			screen.getByRole("button", { name: "Sửa khu vực Phường Mẫu 1" }),
		);
		const form = screen.getByTestId("zone-form");
		expect(form).toHaveTextContent("Sửa khu vực Phường Mẫu 1");
		expect(within(form).getByLabelText("Các nơi giao tới")).toHaveValue(
			"Phố Mẫu\nNgõ Mẫu 12",
		);
		expect(within(form).getByLabelText("Miễn phí giao từ (đồng)")).toHaveValue(
			"200000",
		);
		fireEvent.change(within(form).getByLabelText("Phí giao (đồng)"), {
			target: { value: "20.000" },
		});
		fireEvent.click(within(form).getByTestId("zone-save"));
		await waitFor(() => expect(db.writes).toHaveLength(1));
		expect(db.writes[0]?.ops).toContainEqual(["eq", "id", "zone-a"]);
		expect(db.writes[0]?.ops[0]).toEqual([
			"update",
			{
				name: "Phường Mẫu 1",
				area_names: ["Phố Mẫu", "Ngõ Mẫu 12"],
				fee: 20_000,
				free_from: 200_000,
				min_order: 50_000,
				eta_minutes: 30,
				sort_order: 0,
			},
		]);

		// the twin is off: switching it on would make two active zones of one name
		await waitFor(() => expect(screen.queryByTestId("zone-form")).toBeNull());
		const twin = rows()[1] as HTMLElement;
		fireEvent.click(within(twin).getByTestId("zone-toggle"));
		expect(
			await screen.findByTestId("delivery-settings-message"),
		).toHaveTextContent("Đã có khu vực đang bật cùng tên.");
		expect(db.writes).toHaveLength(1);

		fireEvent.click(
			within(rows()[0] as HTMLElement).getByTestId("zone-toggle"),
		);
		await waitFor(() => expect(db.writes).toHaveLength(2));
		expect(db.writes[1]?.ops[0]).toEqual(["update", { active: false }]);
		await waitFor(() =>
			expect(screen.getByTestId("delivery-no-zone")).toBeInTheDocument(),
		);
		expect(db.toasts.at(-1)).toBe("Đã tắt khu vực Phường Mẫu 1.");
	});

	it("says a store without app orders has nothing to set", async () => {
		db.orderTypes = null;
		await open();
		expect(screen.getByTestId("delivery-settings-none")).toHaveTextContent(
			"Cửa hàng này chưa nhận đơn qua ứng dụng.",
		);
		expect(screen.queryByTestId("delivery-switch")).toBeNull();
	});
});
