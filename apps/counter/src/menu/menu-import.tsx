import { useI18n } from "@fnb/zalo-mini/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { RpcError } from "../lib/rpc";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { Dialog } from "../ui/dialog";
import { button, card, PlainNote } from "../ui/kit";
import {
	importMenuFromPos,
	type MenuImportCounts,
	type MenuImportRefusal,
} from "./menu-api";

// The owner's one-time import of the brand's menu from the POS catalogue (ADR-060), on the Món screen when the menu is
// empty: a button, a confirmation that names the store whose catalogue is used, one call, the counts it answers.

/** The words of each refusal, by what the server said: the answer as data, or the SQLSTATE of a refused call. */
export const REFUSAL_KEYS = {
	already_imported: "menuImport.refusal.alreadyImported",
	menu_not_empty: "menuImport.refusal.menuNotEmpty",
	"42501": "menuImport.refusal.notOwner",
	"22023": "menuImport.refusal.notInBrand",
} as const satisfies Record<MenuImportRefusal | "42501" | "22023", string>;

const COUNT_LABELS = [
	["categories", "menuImport.count.categories"],
	["items", "menuImport.count.items"],
	["sizes", "menuImport.count.sizes"],
	["option_groups", "menuImport.count.optionGroups"],
	["options", "menuImport.count.options"],
	["restricted", "menuImport.count.restricted"],
] as const satisfies readonly [keyof MenuImportCounts, string][];

export interface MenuImportFlow {
	/** the confirmation is open */
	readonly open: boolean;
	/** the call is running: the buttons wait */
	readonly busy: boolean;
	/** a refusal that trying again cannot change: said in place of the button until the screen is opened again */
	readonly refusal: string | null;
	/** a failure that may pass (no network, no answer): said in the confirmation, which stays open to try again */
	readonly retry: string | null;
	/** what the import made, once it has */
	readonly done: MenuImportCounts | null;
	ask(): void;
	cancel(): void;
	confirm(): Promise<void>;
}

/**
 * The import's states: asked (the confirmation), running (one call, however many taps), then done with its counts,
 * refused for good (the server's words, no button), or failed to try again. The menu is read again after the function's
 * own answer, imported or refused as data, since another device may have changed it.
 */
export function useMenuImport(brandId: string | null): MenuImportFlow {
	const { client } = useSession();
	const { store } = useStore();
	const queries = useQueryClient();
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);
	const [retry, setRetry] = useState<string | null>(null);
	const [done, setDone] = useState<MenuImportCounts | null>(null);
	// a second tap lands before the first one's render disables the button: the ref answers it at once
	const running = useRef(false);
	const confirm = async () => {
		if (running.current || brandId === null) return;
		running.current = true;
		setBusy(true);
		setRetry(null);
		try {
			const answer = await importMenuFromPos(client, brandId, store.id);
			if (answer.state === "imported") setDone(answer.counts);
			else setRefusal(REFUSAL_KEYS[answer.refusal]);
			setOpen(false);
			await queries.invalidateQueries({ queryKey: ["counter-menu", store.id] });
		} catch (error) {
			const code = error instanceof RpcError ? error.code : "";
			if (code === "42501" || code === "22023") {
				setRefusal(REFUSAL_KEYS[code]);
				setOpen(false);
			} else {
				setRetry(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				);
			}
		} finally {
			running.current = false;
			setBusy(false);
		}
	};
	return {
		open,
		busy,
		refusal,
		retry,
		done,
		ask: () => {
			setRetry(null);
			setOpen(true);
		},
		cancel: () => {
			if (!running.current) setOpen(false);
		},
		confirm,
	};
}

/** What an empty menu says: the owner's action, the owner's refusal in words, or who can import it. */
export function EmptyMenu({
	owner,
	brandId,
	flow,
}: {
	readonly owner: boolean;
	/** the brand the import fills; null when the store has no single brand to fill */
	readonly brandId: string | null;
	readonly flow: MenuImportFlow;
}) {
	const { t } = useI18n();
	const { store } = useStore();
	return (
		<section
			className={`${card} flex flex-col items-start gap-3 p-5`}
			data-testid="menu-empty"
		>
			<h2 className="text-lg font-extrabold">{t("menuImport.title")}</h2>
			{!owner ? (
				<p className="text-body text-ink-muted">{t("menuImport.staffLead")}</p>
			) : brandId === null ? (
				<PlainNote>{t("menuImport.noBrand")}</PlainNote>
			) : flow.refusal !== null ? (
				<PlainNote tone="negative" testId="menu-import-refusal">
					{t(flow.refusal)}
				</PlainNote>
			) : (
				<>
					<p className="text-body text-ink-muted">
						{t("menuImport.ownerLead", { store: store.name })}
					</p>
					<button
						type="button"
						className={button.primary}
						onClick={flow.ask}
						data-testid="menu-import"
					>
						{t("menuImport.action")}
					</button>
				</>
			)}
		</section>
	);
}

/** The confirmation: the store whose POS catalogue is used, and that it is done once and into an empty menu only. */
export function ImportDialog({ flow }: { readonly flow: MenuImportFlow }) {
	const { t } = useI18n();
	const { store } = useStore();
	return (
		<Dialog
			title={t("menuImport.confirmTitle")}
			onClose={flow.cancel}
			closeLabel={t("common.close")}
			size="sm"
			busy={flow.busy}
			testId="menu-import-dialog"
			footer={
				<>
					<button
						type="button"
						className={button.secondary}
						onClick={flow.cancel}
						disabled={flow.busy}
						data-autofocus
						data-testid="menu-import-cancel"
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className={button.primary}
						onClick={() => void flow.confirm()}
						disabled={flow.busy}
						aria-busy={flow.busy}
						data-testid="menu-import-confirm"
					>
						{flow.busy ? t("menuImport.importing") : t("menuImport.confirm")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-3">
				<p className="text-body" data-testid="menu-import-store">
					{t("menuImport.confirmBody", { store: store.name })}
				</p>
				<p className="text-body text-ink-muted">
					{t("menuImport.confirmOnce")}
				</p>
				{flow.retry === null ? null : (
					<PlainNote tone="negative" testId="menu-import-error">
						{t(flow.retry)}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}

/** What the import made, in numbers; nothing imported (the POS had nothing to sell) is said in words. */
export function ImportResult({
	counts,
}: {
	readonly counts: MenuImportCounts;
}) {
	const { t } = useI18n();
	const { store } = useStore();
	return (
		<section
			className={`${card} flex flex-col gap-3 p-5`}
			role="status"
			data-testid="menu-import-result"
		>
			<h2 className="text-lg font-extrabold">{t("menuImport.doneTitle")}</h2>
			{counts.items === 0 ? (
				<p className="text-body text-ink-muted">
					{t("menuImport.doneEmpty", { store: store.name })}
				</p>
			) : (
				<dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
					{COUNT_LABELS.map(([key, label]) => (
						<div
							key={key}
							className="flex flex-col rounded-card-xl bg-surface-sunken px-4 py-3"
						>
							<dt className="text-sm text-ink-muted">{t(label)}</dt>
							<dd
								className="text-xl font-extrabold"
								data-testid={`menu-import-count-${key}`}
							>
								{counts[key]}
							</dd>
						</div>
					))}
				</dl>
			)}
		</section>
	);
}
