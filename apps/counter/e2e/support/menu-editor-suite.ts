import { expect, signIn, test } from "./fixtures";
import {
	backToList,
	directWrite,
	dropTrial,
	editorRefusals,
	expectAccessible,
	GROUP,
	itemRow,
	MENU,
	namesInTrial,
	ONE,
	offeredTo,
	openItem,
	openMenu,
	row,
	savedOrder,
	saveItem,
	seedTrial,
	sizesOf,
	THREE,
	TOPPINGS,
	type Trial,
	TWO,
	toast,
	trialGroup,
} from "./menu-editor";

// counter:e2e/menu-editor (Quản lý → "Thực đơn và giá", ADR-080, Design 2 screens 16 to 26, and Quản lý → Cửa hàng →
// "Tên hiển thị", ADR-081), on every counter project against the real functions of the local stack, signed in through
// the real counter-session function and the mock Zalo:
// - use cases of the owner: the names in Vietnamese and English ("Chưa có tiếng Anh" until the English is there), a
//   price changed with "Đổi giá …?" and the iPOS reminder then read in "Nhật ký giá", a size added (both named) and
//   removed, the marks ★ ✦ MỚI one at a time and none, the order by a drag of the handle and by the keys (Space, an
//   arrow, Space) and a group by Lên in its sheet, the toppings (a new group, a topping, "Mỗi ly chọn tối đa", the
//   items, a price change), "Hiện trên ứng dụng" off (gone from the customer app, still at the counter), "Xóa món"
//   (an archive: the confirmation, "Món đã xóa", gone from the counter, the log keeps its name), the brand's and the
//   store's display names;
// - each write checked in the database; boundary values and error guessing where the screen answers before the server
//   (a second size without a name, a display name with < and >);
// - decision table of the roles (security): the owner edits; a manager of one store reads with nothing to press and
//   the functions refuse them (42501), as they refuse staff; nobody writes the menu tables directly; a manager sees no
//   display-name card;
// - accessibility: axe (WCAG 2.2 A and AA) finds nothing on the list, the item editor, the price question, the price
//   log, the group sheet, the topping tab and its sheet, the delete question and the display names, in light and dark,
//   and no screen scrolls sideways.

export function describeMenuEditor(): void {
	let trial: Trial;

	test.beforeEach(async ({ db, seeded }) => {
		trial = await seedTrial(db, seeded);
	});

	test.afterEach(async ({ db, seeded }) => {
		await dropTrial(db, seeded);
	});

	test("names in Vietnamese and English: 'Chưa có tiếng Anh' until the English is typed, saved in one call; axe on the list and the editor", async ({
		page,
		seeded,
		db,
	}) => {
		await openMenu(page, seeded);
		await expectAccessible(page, "the list");
		const editor = await openItem(page, ONE);
		await expect(editor.getByLabel(/^Tên tiếng Anh/)).toHaveValue("");
		await expect(editor).toContainText(
			"Chưa có tiếng Anh Khách chọn English vẫn thấy tên tiếng Việt.",
		);
		await expectAccessible(page, "the item editor");
		await editor.getByTestId("menu-item-name").fill("Món thử một đá");
		await editor.getByTestId("menu-item-name-en").fill("Trial one, iced");
		await editor.getByTestId("menu-item-description").fill("Cà phê phin, đá");
		await expect(editor).toContainText(
			"Khách chọn English vẫn thấy mô tả tiếng Việt.",
		);
		await editor
			.getByTestId("menu-item-description-en")
			.fill("Phin coffee, ice");
		await expect(editor).not.toContainText("Chưa có tiếng Anh");
		await saveItem(page);
		await toast(page, "Đã lưu Món thử một đá.");
		await expect
			.poll(async () => await itemRow(db, trial.one))
			.toMatchObject({
				name: "Món thử một đá",
				name_en: "Trial one, iced",
				description: "Cà phê phin, đá",
				description_en: "Phin coffee, ice",
			});
		await backToList(page);
		// the counter shows the Vietnamese name
		await expect(row(page, "Món thử một đá")).toBeVisible();
		// the customer app reads both languages
		const customer = await offeredTo(db, seeded, trial.one);
		expect(customer).toEqual({ customer: true, counter: true });
	});

	test("a price change asks 'Đổi giá …?' with the iPOS reminder and lands in 'Nhật ký giá' under the owner's name", async ({
		page,
		seeded,
		db,
	}) => {
		await openMenu(page, seeded);
		const editor = await openItem(page, TWO);
		await editor.getByLabel("Giá cỡ Vừa (đồng)").fill("31000");
		await saveItem(page);
		const dialog = page.getByRole("dialog", { name: "Đổi giá Món thử hai?" });
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("menu-price-row")).toContainText("30.000đ");
		await expect(dialog.getByTestId("menu-price-row")).toContainText("31.000đ");
		await expect(dialog).toContainText("36.000đ · giữ nguyên");
		await expect(dialog.getByTestId("menu-price-ipos")).toHaveText(
			"Nhớ đổi giá trên iPOS nữa, để tổng trên bill khớp với đơn.",
		);
		await expect(dialog).toContainText(seeded.people.owner.name);
		await expectAccessible(page, "the price question", '[role="dialog"]');
		// Quay lại changes nothing
		await dialog.getByRole("button", { name: "Quay lại" }).click();
		await expect(dialog).toHaveCount(0);
		expect((await sizesOf(db, trial.two)).map((size) => size.price)).toEqual([
			30000, 36000,
		]);
		await saveItem(page);
		await page.getByTestId("menu-price-confirm-save").click();
		await toast(page, "Nhớ đổi giá trên iPOS.");
		await expect
			.poll(async () =>
				(await sizesOf(db, trial.two)).map((size) => size.price).sort(),
			)
			.toEqual([31000, 36000]);
		await backToList(page);
		await expect(row(page, TWO)).toContainText("Vừa 31");
		await page
			.getByTestId("menu-tabs")
			.getByRole("button", { name: "Nhật ký giá" })
			.click();
		const line = page.getByTestId("price-log-line").first();
		await expect(line).toContainText(TWO);
		await expect(line).toContainText("Vừa");
		await expect(line).toContainText("30.000đ → 31.000đ");
		await expect(line).toContainText(seeded.people.owner.name);
		await page.getByTestId("price-log-search").fill("mon thu hai");
		await expect(page.getByTestId("price-log-line").first()).toContainText(TWO);
		await expectAccessible(
			page,
			"the price log",
			'[data-testid="menu-editor"]',
		);
	});

	test("a size added (both sizes named first) and removed again", async ({
		page,
		seeded,
		db,
	}) => {
		await openMenu(page, seeded);
		const editor = await openItem(page, ONE);
		await editor.getByTestId("menu-size-add").click();
		const rows = editor.getByTestId("menu-size-row");
		await expect(rows).toHaveCount(2);
		await rows.nth(1).getByTestId("menu-size-label").fill("Lớn");
		await rows.nth(1).getByTestId("menu-size-label-en").fill("Large");
		await rows.nth(1).getByTestId("menu-size-price").fill("35000");
		await saveItem(page);
		// two sizes: the first needs its name too, opened, said and focused
		const first = rows.nth(0).getByTestId("menu-size-label");
		await expect(first).toBeFocused();
		await expect(rows.nth(0)).toContainText("Món nhiều cỡ: mỗi cỡ cần tên.");
		await first.fill("Vừa");
		await rows.nth(0).getByTestId("menu-size-label-en").fill("Medium");
		await saveItem(page);
		const dialog = page.getByRole("dialog", { name: "Đổi giá Món thử một?" });
		await expect(dialog.getByTestId("menu-price-row")).toContainText("Cỡ mới");
		await page.getByTestId("menu-price-confirm-save").click();
		await toast(page, "Đã lưu Món thử một");
		await expect
			.poll(async () => await sizesOf(db, trial.one))
			.toEqual([
				{ label: "Vừa", label_en: "Medium", price: 29000 },
				{ label: "Lớn", label_en: "Large", price: 35000 },
			]);
		// the circles: M and L from the English names
		await expect(rows.nth(1)).toContainText("EN: Large");
		await rows.nth(1).getByRole("button", { name: "Bỏ cỡ Lớn" }).click();
		await expect(rows).toHaveCount(1);
		await expect(
			editor.getByRole("button", { name: "Bỏ cỡ Vừa" }),
		).toBeDisabled();
		await saveItem(page);
		await toast(page, "Đã lưu Món thử một.");
		await expect
			.poll(async () => (await sizesOf(db, trial.one)).length)
			.toBe(1);
		await backToList(page);
		await expect(row(page, ONE)).toContainText("Vừa 29");
		await expect(row(page, ONE)).not.toContainText("Lớn");
	});

	test("the marks ★ ✦ MỚI, one at a time or none, shown in the list", async ({
		page,
		seeded,
		db,
	}) => {
		await openMenu(page, seeded);
		const expected: [string, string[], RegExp | null][] = [
			["★ Bán chạy", ["best_seller"], /★/],
			["✦ Nên thử", ["must_try"], /✦/],
			["Mới", ["new"], /Mới/],
			["Mới", [], null],
		];
		for (const [mark, labels, inList] of expected) {
			const editor = await openItem(page, THREE);
			const chip = editor
				.getByTestId("menu-item-marks")
				.getByRole("button", { name: mark, exact: true });
			await chip.click();
			await expect(chip).toHaveAttribute(
				"aria-pressed",
				labels.length === 0 ? "false" : "true",
			);
			await expect(
				editor.getByTestId("menu-item-marks").locator('[aria-pressed="true"]'),
			).toHaveCount(labels.length);
			await saveItem(page);
			await toast(page, `Đã lưu ${THREE}.`);
			await expect
				.poll(async () => (await itemRow(db, trial.three))?.labels)
				.toEqual(labels);
			await backToList(page);
			const link = row(page, THREE).getByTestId("menu-item-open");
			if (inList === null) await expect(link).toHaveText(/^Món thử ba25/);
			else await expect(link).toContainText(inList);
		}
		await expect(page.getByTestId("menu-editor")).toContainText(
			"Thứ tự ở đây là thứ tự khách thấy",
		);
	});

	test("the order: a drag of the handle, then the keys (Space, arrow, Space), and a group moved up in its sheet", async ({
		page,
		seeded,
		db,
	}) => {
		await openMenu(page, seeded);
		// the group in the middle of the screen: clear of the phone's tab bar and of the edges where a drag scrolls
		await trialGroup(page).evaluate((element) =>
			element.scrollIntoView({ block: "center" }),
		);
		expect(await namesInTrial(page)).toEqual([ONE, TWO, THREE]);
		// a drag: "Món thử ba" taken above "Món thử một"
		const handle = row(page, THREE).getByTestId("menu-item-handle");
		const from = await handle.boundingBox();
		const target = await row(page, ONE).boundingBox();
		if (from === null || target === null) throw new Error("no boxes");
		await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
		await page.mouse.down();
		await page.mouse.move(
			from.x + from.width / 2,
			from.y + from.height / 2 - 12,
			{
				steps: 3,
			},
		);
		await page.mouse.move(from.x + from.width / 2, target.y + 4, { steps: 12 });
		await expect.poll(() => namesInTrial(page)).toEqual([THREE, ONE, TWO]);
		await page.mouse.up();
		await toast(page, "Đã đổi thứ tự.");
		await expect.poll(() => savedOrder(db, trial)).toEqual([THREE, ONE, TWO]);
		// the keys: "Món thử hai" lifted, up one, dropped; each step said
		const two = row(page, TWO).getByTestId("menu-item-handle");
		await two.focus();
		await two.press("Space");
		await expect(page.getByTestId("reorder-voice")).toContainText(
			"Đã nhấc Món thử hai, vị trí 3 trên 3.",
		);
		await two.press("ArrowUp");
		await expect(page.getByTestId("reorder-voice")).toContainText(
			"Món thử hai: vị trí 2 trên 3.",
		);
		await expect(row(page, TWO).getByTestId("menu-item-handle")).toBeFocused();
		await row(page, TWO).getByTestId("menu-item-handle").press("Space");
		await expect.poll(() => namesInTrial(page)).toEqual([THREE, TWO, ONE]);
		await expect.poll(() => savedOrder(db, trial)).toEqual([THREE, TWO, ONE]);
		// Escape puts a lifted row back and saves nothing
		const one = row(page, ONE).getByTestId("menu-item-handle");
		await one.focus();
		await one.press("Space");
		await one.press("ArrowUp");
		await row(page, ONE).getByTestId("menu-item-handle").press("Escape");
		await expect.poll(() => namesInTrial(page)).toEqual([THREE, TWO, ONE]);
		expect(await savedOrder(db, trial)).toEqual([THREE, TWO, ONE]);
		// a group moved up in its sheet ("Sửa nhóm"), saved at once
		await page.getByRole("button", { name: `Sửa nhóm ${GROUP}` }).click();
		const sheet = page.getByTestId("menu-group-sheet");
		await expect(sheet.getByTestId("menu-group-position")).toHaveText(
			"Nhóm thứ 4 / 4",
		);
		await expect(sheet.getByTestId("menu-group-down")).toBeDisabled();
		await expectAccessible(page, "the group sheet", '[role="dialog"]');
		await sheet.getByTestId("menu-group-up").click();
		await expect(sheet.getByTestId("menu-group-position")).toHaveText(
			"Nhóm thứ 3 / 4",
		);
		await expect
			.poll(async () =>
				(
					await db<{ name: string }[]>`select name from public.menu_categories
						where brand_id = ${seeded.brandId} order by sort_order`
				).map((each) => each.name),
			)
			.toEqual(["Cà phê", "Trà", GROUP, "Bánh"]);
		await sheet.getByRole("button", { name: "Hủy" }).click();
		await expect(sheet).toHaveCount(0);
	});

	test("toppings: a new group with a topping, the maximum per cup and the items, then a price change asked first", async ({
		page,
		seeded,
		db,
	}) => {
		await openMenu(page, seeded);
		await page
			.getByTestId("menu-tabs")
			.getByRole("button", { name: /^Topping/ })
			.click();
		await expect(page.getByTestId("menu-toppings")).toBeVisible();
		await expectAccessible(
			page,
			"the topping tab",
			'[data-testid="menu-editor"]',
		);
		await page.getByTestId("menu-topping-group-add").click();
		const groupSheet = page.getByTestId("menu-topping-group-sheet");
		await groupSheet.getByLabel(/^Tên nhóm/).fill(TOPPINGS);
		await groupSheet.getByLabel(/^Tên tiếng Anh/).fill("Trial add-ons");
		await groupSheet.getByTestId("menu-topping-group-done").click();
		const block = page.locator(
			`[data-testid="menu-topping-group"][data-group="${TOPPINGS}"]`,
		);
		await expect(block).toBeVisible();
		await expect(page.getByTestId("menu-toppings-bar")).toContainText(
			"Nhóm topping mới chưa lưu.",
		);
		await block.getByTestId("menu-topping-add").click();
		const sheet = page.getByTestId("menu-topping-sheet");
		await sheet.getByTestId("menu-topping-name").fill("Trân châu thử");
		await sheet.getByTestId("menu-topping-name-en").fill("Trial pearls");
		await sheet.getByTestId("menu-topping-price").fill("1000001");
		await sheet.getByTestId("menu-topping-done").click();
		await expect(sheet).toContainText("Giá thêm từ 0đ đến 1.000.000đ.");
		await expectAccessible(page, "the topping sheet", '[role="dialog"]');
		await sheet.getByTestId("menu-topping-price").fill("10000");
		await sheet.getByTestId("menu-topping-done").click();
		await expect(sheet).toHaveCount(0);
		await block.getByTestId("menu-topping-max-more").click();
		await expect(block.getByTestId("menu-topping-max")).toHaveText("3");
		const items = page
			.getByTestId("menu-topping-items")
			.filter({ has: page.getByText(GROUP) })
			.last();
		await items.getByLabel(ONE).check();
		await page.getByTestId("menu-toppings-save").click();
		await toast(page, `Đã lưu topping ${TOPPINGS}.`);
		await expect
			.poll(async () => {
				const [found] = await db<
					{ max_select: number; options: string[]; items: string[] }[]
				>`select g.max_select,
						array(select o.name from public.menu_options o where o.group_id = g.id order by o.sort_order) as options,
						array(select l.item_id::text from public.menu_item_option_groups l where l.group_id = g.id) as items
					from public.menu_option_groups g where g.brand_id = ${seeded.brandId} and g.name = ${TOPPINGS}`;
				return found;
			})
			.toEqual({
				max_select: 3,
				options: ["Trân châu thử"],
				items: [trial.one],
			});
		// a price change of a topping that was there is asked first
		await page
			.getByRole("button", { name: /^Trân châu thử .*bấm để sửa$/ })
			.click();
		await sheet.getByTestId("menu-topping-price").fill("12000");
		await sheet.getByTestId("menu-topping-done").click();
		await page.getByTestId("menu-toppings-save").click();
		const ask = page.getByRole("dialog", { name: `Đổi giá ${TOPPINGS}?` });
		await expect(ask.getByTestId("menu-price-row")).toContainText("10.000đ");
		await expect(ask.getByTestId("menu-price-ipos")).toBeVisible();
		await page.getByTestId("menu-price-confirm-save").click();
		await toast(page, `Đã lưu topping ${TOPPINGS}.`);
		await expect
			.poll(async () => {
				const [found] = await db<{ price: number }[]>`
					select o.price_delta::int as price from public.menu_options o
					join public.menu_option_groups g on g.id = o.group_id
					where g.brand_id = ${seeded.brandId} and g.name = ${TOPPINGS}`;
				return found?.price;
			})
			.toBe(12000);
		// the item now offers it
		await page
			.getByTestId("menu-tabs")
			.getByRole("button", { name: /^Món/ })
			.click();
		const editor = await openItem(page, ONE);
		await expect(
			editor.getByRole("switch", { name: `Có ${TOPPINGS}` }),
		).toHaveAttribute("aria-checked", "true");
		await expect(editor).toContainText("Trân châu thử +12k");
	});

	test("'Hiện trên ứng dụng' off: gone from the customer app, still sold at the counter", async ({
		page,
		seeded,
		db,
	}) => {
		expect(await offeredTo(db, seeded, trial.one)).toEqual({
			customer: true,
			counter: true,
		});
		await openMenu(page, seeded);
		const editor = await openItem(page, ONE);
		const inApp = editor.getByRole("switch", { name: "Hiện trên ứng dụng" });
		await expect(inApp).toHaveAttribute("aria-checked", "true");
		await inApp.click();
		await expect(inApp).toHaveAttribute("aria-checked", "false");
		await saveItem(page);
		await toast(page, `Đã lưu ${ONE}.`);
		await expect
			.poll(async () => (await itemRow(db, trial.one))?.in_app)
			.toBe(false);
		expect(await itemRow(db, trial.one)).toMatchObject({ visible: true });
		expect(await offeredTo(db, seeded, trial.one)).toEqual({
			customer: false,
			counter: true,
		});
		await backToList(page);
		await expect(row(page, ONE)).toContainText("Ẩn trên ứng dụng");
		await expect(row(page, ONE).getByRole("switch")).toHaveAttribute(
			"aria-checked",
			"true",
		);
	});

	test("'Xóa món' archives: asked first, gone from the list and the counter, listed under 'Món đã xóa', its name kept in the log", async ({
		page,
		seeded,
		db,
	}) => {
		await openMenu(page, seeded);
		const editor = await openItem(page, THREE);
		await editor.getByTestId("menu-item-delete").click();
		const dialog = page.getByRole("dialog", { name: `Xóa món ${THREE}?` });
		await expect(dialog).toContainText(
			"Đơn cũ, báo cáo và nhật ký giá vẫn giữ tên món.",
		);
		await expect(dialog).toContainText(seeded.people.owner.name);
		await expectAccessible(page, "the delete question", '[role="dialog"]');
		await dialog.getByRole("button", { name: "Quay lại" }).click();
		await expect(dialog).toHaveCount(0);
		expect((await itemRow(db, trial.three))?.archived).toBe(false);
		await editor.getByTestId("menu-item-delete").click();
		await page.getByTestId("menu-delete-confirm-yes").click();
		await toast(page, `Đã xóa ${THREE} khỏi thực đơn.`);
		await expect(page.getByTestId("menu-list")).toBeVisible();
		await expect(page).toHaveURL(/#\/quan-ly\/thuc-don$/);
		await expect(row(page, THREE)).toHaveCount(0);
		const archived = page.getByTestId("menu-archived");
		await archived.locator("summary").click();
		await expect(archived).toContainText(THREE);
		await expect(archived).toContainText(seeded.people.owner.name);
		// an archive, never a delete: the row is there, archived, and the counter no longer sells it
		await expect
			.poll(async () => (await itemRow(db, trial.three))?.archived)
			.toBe(true);
		expect(await offeredTo(db, seeded, trial.three)).toEqual({
			customer: false,
			counter: false,
		});
		await page
			.getByTestId("menu-tabs")
			.getByRole("button", { name: "Nhật ký giá" })
			.click();
		await page.getByTestId("price-log-search").fill("thu ba");
		await expect(page.getByTestId("price-log-line").first()).toContainText(
			THREE,
		);
		// its old address says so
		await page.goto(`${MENU}/mon/${trial.three}`);
		await expect(page.getByTestId("menu-item-missing")).toContainText(
			"Món này đã bị xóa khỏi thực đơn.",
		);
	});

	test("roles: a manager of one store reads the menu with nothing to press; the functions refuse them and staff; nobody writes the tables", async ({
		page,
		seeded,
		db,
	}) => {
		await signIn(page, seeded.people.manager);
		await page.goto(MENU);
		await expect(page.getByTestId("menu-edit-readonly")).toContainText(
			"Chỉ chủ quán hoặc quản lý của mọi quán thuộc thương hiệu sửa được thực đơn.",
		);
		await expect(row(page, ONE)).toBeVisible();
		await expect(page.getByTestId("menu-item-handle")).toHaveCount(0);
		await expect(page.getByTestId("menu-add-item")).toHaveCount(0);
		await expect(page.getByTestId("menu-group-edit")).toHaveCount(0);
		await expect(row(page, ONE).getByRole("switch")).toBeDisabled();
		const editor = await openItem(page, ONE);
		await expect(editor.getByTestId("menu-item-name")).toBeDisabled();
		await expect(page.getByTestId("menu-item-save")).toHaveCount(0);
		await expectAccessible(page, "the read-only editor");
		const refused = {
			save: "42501",
			archive: "42501",
			reorder: "42501",
			write: "42501",
		};
		expect(
			await editorRefusals(db, seeded, seeded.people.manager.id, trial),
		).toEqual(refused);
		expect(
			await editorRefusals(db, seeded, seeded.people.staff.id, trial),
		).toEqual(refused);
		// the owner may call the functions, never write the tables directly
		expect(await directWrite(db, seeded.people.owner.id, trial)).toBe("42501");
		expect(await itemRow(db, trial.one)).toMatchObject({ name: ONE });
		// staff do not reach the page
		await signIn(page, seeded.people.staff);
		await page.goto(MENU);
		await expect(page.getByTestId("managers-only")).toBeVisible();
	});

	test("the owner's display names: the store's and the brand's saved, refusals under the field, back to the iPOS name; a manager sees no card", async ({
		page,
		seeded,
		db,
	}) => {
		await signIn(page, seeded.people.owner);
		await page.goto("/#/quan-ly/cua-hang");
		const card = page.getByTestId("store-names");
		await expect(card).toBeVisible();
		await expectAccessible(
			page,
			"the display names",
			'[data-testid="store-info"]',
		);
		const store = card.getByLabel("Tên cửa hàng");
		await expect(store).toHaveAttribute("placeholder", "Cửa hàng mẫu A");
		// the markup characters are refused before any call
		await store.fill("Quầy <b>thử</b>");
		await card.getByTestId("store-names-store-save").click();
		await expect(card.getByTestId("store-names-error-store")).toHaveText(
			"Tên chỉ có một dòng, không có ký tự điều khiển, dấu < hoặc dấu >.",
		);
		await expect(store).toBeFocused();
		await expectAccessible(
			page,
			"a refused name",
			'[data-testid="store-names"]',
		);
		await store.fill("Quầy thử A");
		await store.press("Enter");
		await toast(page, "Đã lưu tên.");
		await expect
			.poll(async () => {
				const [found] = await db<
					{ name: string; display_name: string | null }[]
				>`
					select name, display_name from public.stores where id = ${seeded.storeA}`;
				return found;
			})
			.toEqual({ name: "Cửa hàng mẫu A", display_name: "Quầy thử A" });
		await expect(page.getByTestId("store-info")).toContainText(
			"Khách của Quầy thử A thấy",
		);
		await expect(card.getByTestId("store-names-store-clear")).toBeVisible();
		const brand = card.getByLabel("Tên thương hiệu");
		await brand.fill("   ");
		await card.getByTestId("store-names-brand-save").click();
		await expect(card.getByTestId("store-names-error-brand")).toHaveText(
			"Nhập tên thương hiệu.",
		);
		await brand.fill("Thương hiệu thử");
		await card.getByTestId("store-names-brand-save").click();
		await toast(page, "Đã lưu tên.");
		await expect
			.poll(async () => {
				const [found] = await db<{ display_name: string }[]>`
					select display_name from public.brands where id = ${seeded.brandId}`;
				return found?.display_name;
			})
			.toBe("Thương hiệu thử");
		// the store's own name back to the iPOS one
		await card.getByTestId("store-names-store-clear").click();
		await expect(store).toHaveValue("");
		await expect
			.poll(async () => {
				const [found] = await db<{ display_name: string | null }[]>`
					select display_name from public.stores where id = ${seeded.storeA}`;
				return found?.display_name;
			})
			.toBeNull();
		const [log] = await db<{ count: number }[]>`
			select count(*)::int as count from public.display_name_changes
			where tenant_id = ${seeded.tenantId} and changed_by = ${seeded.people.owner.id}`;
		expect(log?.count ?? 0).toBeGreaterThanOrEqual(3);
		// a manager reads the page without the card
		await signIn(page, seeded.people.manager);
		await page.goto("/#/quan-ly/cua-hang");
		await expect(page.getByTestId("store-info-form")).toBeVisible();
		await expect(page.getByTestId("store-names")).toHaveCount(0);
	});
}
