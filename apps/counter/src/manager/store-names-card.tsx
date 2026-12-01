import { useI18n } from "@fnb/zalo-mini/i18n";
import { QueryClientContext } from "@tanstack/react-query";
import { type FormEvent, useContext, useId, useRef, useState } from "react";
import { useSession } from "../lib/session";
import { button, card, field } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	type BrandName,
	checkDisplayName,
	DISPLAY_NAME_MAX,
	nameSaveError,
	type StoreInfoPage as StoreInfoData,
	saveBrandName,
	saveStoreName,
} from "./store-info";

type Which = "brand" | "store";

/**
 * Quản lý → Cửa hàng, "Tên hiển thị" (ADR-081): the owner's names of the brand and of the store, which every app,
 * receipt and Zalo message shows and the iPOS sync never overwrites. Drawn for owners only (can_name_store or
 * can_name_brand): a manager reads the names in the rest of the page. Each name is its own small form with its own
 * button, its refusal said under its field; the store's name can be cleared back to the iPOS name, the brand's cannot.
 */
export function StoreNamesCard({
	data,
	onSaved,
}: {
	readonly data: StoreInfoData;
	readonly onSaved: (next: StoreInfoData) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { show } = useToast();
	// the top bar's brand name (lib/brand-name) and the stores' names (lib/store) are asked again after a save, when the
	// counter has a query client
	const queries = useContext(QueryClientContext);
	const id = useId();
	const brand: BrandName | null = data.brand ?? null;
	const posName = data.store.pos_name ?? data.store.name;
	const storeName = data.store.display_name ?? null;
	const [text, setText] = useState<Record<Which, string>>({
		brand: brand?.display_name ?? "",
		store: storeName ?? "",
	});
	const [errors, setErrors] = useState<Partial<Record<Which, string>>>({});
	const [busy, setBusy] = useState<Which | null>(null);
	const inputs = useRef<Partial<Record<Which, HTMLInputElement | null>>>({});

	const refuse = (which: Which, key: string) => {
		setErrors({ [which]: key });
		inputs.current[which]?.focus();
	};

	const save = async (which: Which, typed: string) => {
		setErrors({});
		const check = checkDisplayName(typed, which === "store");
		if (!check.ok) {
			refuse(which, check.key);
			return;
		}
		setBusy(which);
		try {
			if (which === "brand") {
				if (brand === null || check.value === null) return;
				const answer = await saveBrandName(client, brand.id, check.value);
				setText((now) => ({ ...now, brand: answer.brand.display_name }));
				onSaved({ ...data, brand: answer.brand });
				void queries?.invalidateQueries({ queryKey: ["counter-brand"] });
				show(
					t(
						answer.state === "saved"
							? "storeInfo.names.saved"
							: "storeInfo.names.unchanged",
					),
				);
			} else {
				const answer = await saveStoreName(client, data.store.id, check.value);
				setText((now) => ({
					...now,
					store: answer.store.display_name ?? "",
				}));
				onSaved({
					...data,
					store: {
						...data.store,
						name: answer.store.name,
						pos_name: answer.store.pos_name,
						display_name: answer.store.display_name,
					},
				});
				// the store's name on this counter's ticket, top bar and picker (lib/store) follows at once
				void queries?.invalidateQueries({ queryKey: ["store-names"] });
				show(
					t(
						answer.state === "saved"
							? "storeInfo.names.saved"
							: "storeInfo.names.unchanged",
					),
				);
			}
		} catch (error) {
			refuse(which, nameSaveError(error));
		} finally {
			setBusy(null);
		}
	};

	const submit = (which: Which) => (event: FormEvent) => {
		event.preventDefault();
		void save(which, text[which]);
	};

	const nameField = (which: Which, label: string, hint: string) => (
		<div className="flex flex-col gap-1">
			<label htmlFor={`${id}-${which}`} className="font-bold">
				{label}
			</label>
			<input
				id={`${id}-${which}`}
				ref={(node) => {
					inputs.current[which] = node;
				}}
				className={field}
				value={text[which]}
				placeholder={which === "store" ? posName : undefined}
				autoComplete="off"
				spellCheck={false}
				aria-invalid={errors[which] !== undefined}
				aria-describedby={
					errors[which] === undefined
						? `${id}-${which}-hint`
						: `${id}-${which}-hint ${id}-${which}-error`
				}
				onChange={(event) =>
					setText((now) => ({ ...now, [which]: event.target.value }))
				}
				data-testid={`store-names-${which}`}
			/>
			<p id={`${id}-${which}-hint`} className="text-sm text-ink-muted">
				{hint}
			</p>
			{errors[which] === undefined ? null : (
				<p
					id={`${id}-${which}-error`}
					className="text-sm font-bold text-negative"
					data-testid={`store-names-error-${which}`}
				>
					{t(errors[which] ?? "common.failed")}
				</p>
			)}
		</div>
	);

	return (
		<section
			className={`${card} flex flex-col gap-4 p-4`}
			aria-labelledby={`${id}-title`}
			data-testid="store-names"
		>
			<div className="flex flex-col gap-1">
				<h2 id={`${id}-title`} className="font-extrabold">
					{t("storeInfo.names.title")}
				</h2>
				<p className="text-sm text-ink-muted">{t("storeInfo.names.lead")}</p>
			</div>
			{brand === null ? null : data.can_name_brand === true ? (
				<form
					className="flex flex-col gap-3"
					noValidate
					onSubmit={submit("brand")}
					data-testid="store-names-brand-form"
				>
					{nameField(
						"brand",
						t("storeInfo.names.brand"),
						t("storeInfo.names.brandHint", { max: DISPLAY_NAME_MAX }),
					)}
					<button
						type="submit"
						className={button.secondary}
						disabled={busy !== null}
						data-testid="store-names-brand-save"
					>
						{t("storeInfo.names.saveBrand")}
					</button>
				</form>
			) : (
				<p className="text-body" data-testid="store-names-brand-read">
					{t("storeInfo.names.brandRead", { name: brand.display_name })}
				</p>
			)}
			{data.can_name_store === true ? (
				<form
					className="flex flex-col gap-3"
					noValidate
					onSubmit={submit("store")}
					data-testid="store-names-store-form"
				>
					{nameField(
						"store",
						t("storeInfo.names.store"),
						storeName === null
							? t("storeInfo.names.storeHint", {
									pos: posName,
									max: DISPLAY_NAME_MAX,
								})
							: t("storeInfo.names.storeHintSet", {
									pos: posName,
									max: DISPLAY_NAME_MAX,
								}),
					)}
					<div className="flex flex-wrap gap-3">
						<button
							type="submit"
							className={button.secondary}
							disabled={busy !== null}
							data-testid="store-names-store-save"
						>
							{t("storeInfo.names.saveStore")}
						</button>
						{storeName === null ? null : (
							<button
								type="button"
								className={button.quiet}
								disabled={busy !== null}
								onClick={() => void save("store", "")}
								data-testid="store-names-store-clear"
							>
								{t("storeInfo.names.usePos")}
							</button>
						)}
					</div>
				</form>
			) : null}
		</section>
	);
}
