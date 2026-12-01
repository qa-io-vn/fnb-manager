import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithLanguage } from "../../test/render";
import { settingsAccess } from "../access";
import type { Membership, StoreProfile } from "../source";
import { StoreNameForm, type StoreNameOutcome } from "./store-name-form";

// web:unit/store-name-form (ADR-081, Cài đặt → Cửa hàng → "Tên hiển thị"): the owner's display name of a store.
// Techniques:
// - a decision table of who opens the block (an owner with every store, an owner whose scope holds the store, an owner
//   limited to another store, a manager, a viewer) × the access rule of owner_set_store_name → a field or the name
//   read-only;
// - state transitions of the field: unset → typed → saved; set → cleared with "Dùng tên trên POS" or an empty field;
//   unchanged (no save); the profile changing under the form (a save elsewhere) resets the draft;
// - equivalence partitions of what is typed (a valid name, spaces around it, too long, a line break, a bidirectional
//   override, < or >), with the error shown before anything is sent;
// - the outcomes in their own words: saved, cleared, unchanged, refused by the server's 22023 and 42501.

const STORE = "55555555-5555-4555-8555-000000000001";
const OTHER = "55555555-5555-4555-8555-000000000002";

function profile(overrides: Partial<StoreProfile> = {}): StoreProfile {
	return {
		storeId: STORE,
		posAccountId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
		name: "Cửa hàng mẫu 1",
		posName: "Cửa hàng mẫu 1",
		displayName: null,
		address: null,
		timeZone: "Asia/Ho_Chi_Minh",
		businessDayStartMinutes: 0,
		...overrides,
	} as StoreProfile;
}

function accessOf(membership: Membership) {
	return settingsAccess("storeName", membership, STORE);
}

const OWNER = accessOf({ role: "owner", storeIds: null });

function renderForm(
	options: {
		profile?: StoreProfile;
		access?: ReturnType<typeof accessOf>;
		outcome?: StoreNameOutcome;
		saving?: boolean;
	} = {},
) {
	const onSave = vi.fn();
	const onEdit = vi.fn();
	const view = renderWithLanguage(
		<StoreNameForm
			profile={options.profile ?? profile()}
			access={options.access ?? OWNER}
			saving={options.saving ?? false}
			outcome={options.outcome ?? { kind: "idle" }}
			onSave={onSave}
			onEdit={onEdit}
		/>,
	);
	return { ...view, onSave, onEdit };
}

describe("who may name a store", () => {
	it.each([
		["an owner with every store", { role: "owner", storeIds: null }, true],
		[
			"an owner whose scope holds the store",
			{ role: "owner", storeIds: [STORE] },
			true,
		],
		[
			"an owner limited to another store",
			{ role: "owner", storeIds: [OTHER] },
			false,
		],
		["a manager", { role: "manager", storeIds: null }, false],
		["a viewer", { role: "viewer", storeIds: null }, false],
	] as const)("%s: a field %s", (_who, membership, canWrite) => {
		renderForm({
			access: accessOf(membership as Membership),
			profile: profile({ name: "Tên mới", displayName: "Tên mới" }),
		});
		if (canWrite) {
			expect(screen.getByTestId("store-display-name-input")).toHaveValue(
				"Tên mới",
			);
			expect(screen.queryByTestId("store-display-name-read-only")).toBeNull();
		} else {
			expect(screen.queryByTestId("store-display-name-input")).toBeNull();
			expect(screen.getByTestId("store-display-name-value")).toHaveTextContent(
				"Tên mới",
			);
			expect(
				screen.getByTestId("store-display-name-read-only"),
			).toHaveTextContent(
				"Chỉ chủ của cửa hàng này mới đổi được tên hiển thị.",
			);
		}
	});

	it("tells a reader that no name is set", () => {
		renderForm({ access: accessOf({ role: "manager", storeIds: null }) });
		expect(screen.getByTestId("store-display-name-value")).toHaveTextContent(
			"Chưa đặt",
		);
	});

	it("writes a name with markup as text for a reader", () => {
		const name = '<img src=x onerror="alert(1)">';
		const { container } = renderForm({
			access: accessOf({ role: "viewer", storeIds: null }),
			profile: profile({ name, displayName: name }),
		});
		expect(container.querySelector("img")).toBeNull();
		expect(screen.getByTestId("store-display-name-value")).toHaveTextContent(
			name,
		);
	});
});

describe("the owner's field", () => {
	it("saves a typed name, trimmed, and offers the POS name as the placeholder", async () => {
		const user = userEvent.setup();
		const { onSave, onEdit } = renderForm();
		const input = screen.getByTestId("store-display-name-input");
		expect(input).toHaveAttribute("placeholder", "Cửa hàng mẫu 1");
		await user.type(input, "  Tên mới  ");
		expect(onEdit).toHaveBeenCalled();
		await user.click(screen.getByTestId("store-display-name-save"));
		expect(onSave).toHaveBeenCalledWith("Tên mới");
		expect(screen.queryByTestId("store-display-name-use-pos")).toBeNull();
	});

	it("does not save a name that did not change", async () => {
		const user = userEvent.setup();
		const { onSave } = renderForm({
			profile: profile({ name: "Tên mới", displayName: "Tên mới" }),
		});
		await user.click(screen.getByTestId("store-display-name-save"));
		expect(onSave).not.toHaveBeenCalled();
		expect(screen.getByTestId("store-display-name-save")).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	});

	it("clears a set name with Dùng tên trên POS, or with an empty field", async () => {
		const user = userEvent.setup();
		const set = profile({ name: "Tên mới", displayName: "Tên mới" });
		const first = renderForm({ profile: set });
		await user.click(screen.getByTestId("store-display-name-use-pos"));
		expect(first.onSave).toHaveBeenCalledWith(null);
		first.unmount();
		const second = renderForm({ profile: set });
		await user.clear(screen.getByTestId("store-display-name-input"));
		await user.click(screen.getByTestId("store-display-name-save"));
		expect(second.onSave).toHaveBeenCalledWith(null);
	});

	it.each([
		["too long", "a".repeat(81), "Tối đa 80 ký tự."],
		["with a bidirectional override", "Tên‮mới", "không dùng dấu xuống dòng"],
		["with <", "Tên <b>", "Không dùng dấu < hoặc dấu >."],
	])(
		"refuses a name %s before anything is sent",
		async (_case, typed, message) => {
			const user = userEvent.setup();
			const { onSave } = renderForm();
			const input = screen.getByTestId("store-display-name-input");
			await user.click(input);
			await user.paste(typed);
			expect(
				screen.getByText(
					new RegExp(message.replace(/[.*+?^${}()|[\]\\<>]/g, "\\$&")),
				),
			).toBeInTheDocument();
			await user.click(screen.getByTestId("store-display-name-save"));
			expect(onSave).not.toHaveBeenCalled();
		},
	);

	it("starts again from the saved name when the profile changes under it", () => {
		const view = renderForm({ profile: profile() });
		view.rerender(
			<StoreNameForm
				profile={profile({ name: "Tên khác", displayName: "Tên khác" })}
				access={OWNER}
				saving={false}
				outcome={{ kind: "idle" }}
				onSave={vi.fn()}
				onEdit={vi.fn()}
			/>,
		);
		expect(screen.getByTestId("store-display-name-input")).toHaveValue(
			"Tên khác",
		);
	});

	it("keeps the field read-only while saving", () => {
		renderForm({ saving: true });
		expect(screen.getByTestId("store-display-name-input")).toHaveAttribute(
			"readonly",
		);
		expect(screen.getByTestId("store-display-name-status")).toHaveTextContent(
			"Đang lưu",
		);
	});
});

describe("the outcome in its own words", () => {
	it.each([
		[{ kind: "saved", state: "saved", cleared: false }, "Đã lưu tên hiển thị."],
		[{ kind: "saved", state: "saved", cleared: true }, "Đã bỏ tên hiển thị"],
		[
			{ kind: "saved", state: "unchanged", cleared: false },
			"Tên hiển thị không đổi.",
		],
		[
			{ kind: "refused", errorKey: "settings.store.displayName.refused" },
			"tên cần từ 1 đến 80 ký tự",
		],
		[
			{ kind: "refused", errorKey: "settings.store.displayName.forbidden" },
			"chỉ chủ của cửa hàng này mới đổi được",
		],
	] as const)("%j", (outcome, text) => {
		renderForm({ outcome: outcome as StoreNameOutcome });
		expect(screen.getByTestId("store-display-name-status")).toHaveTextContent(
			text,
		);
	});
});
