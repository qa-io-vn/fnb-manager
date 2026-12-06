import { useI18n } from "@fnb/zalo-mini/i18n";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { RpcError, rpc } from "../lib/rpc";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { counterQr, counterQrAddress } from "../shift/api";
import { PrinterIcon } from "../ui/icons";
import { button, card, Loading, PageTitle, PlainNote } from "../ui/kit";
import { QrCode } from "../ui/qr";
import { useToast } from "../ui/toast";

interface TableLink {
	readonly id: string;
	readonly label: string;
	readonly area: string | null;
	readonly active: boolean;
	readonly qr_version: number;
	readonly token: string | null;
	readonly link: string | null;
	/** the web ordering page of the table (2D): null without the brand's table origin or the store's code */
	readonly web_link?: string | null;
}

/** What a printed table card opens (O-2): the Zalo Mini App, the web ordering page, or both side by side. */
export type QrTarget = "zalo" | "web" | "both";

interface TableLinks {
	readonly missing: string | null;
	readonly web_missing?: string | null;
	readonly target?: QrTarget;
	readonly tables: TableLink[];
}

/** The codes a table card prints for a target: Zalo's link, the web link, or both; a missing one is left out. */
export function cardCodes(
	table: Pick<TableLink, "link" | "web_link">,
	target: QrTarget,
): { readonly kind: "zalo" | "web"; readonly link: string }[] {
	const codes: { kind: "zalo" | "web"; link: string }[] = [];
	if (target !== "web" && table.link !== null)
		codes.push({ kind: "zalo", link: table.link });
	if (target !== "zalo" && table.web_link)
		codes.push({ kind: "web", link: table.web_link });
	return codes;
}

const TARGETS: readonly QrTarget[] = ["zalo", "web", "both"];

/**
 * Quản lý → Mã QR: the counter's code for clocking in and each table's ordering code, to print; either can be retired.
 * The table cards open what the store chose (O-2): the Zalo Mini App, the web ordering page, or both codes side by side.
 */
export function QrPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { show } = useToast();
	const [confirm, setConfirm] = useState<string | null>(null);
	const counter = useQuery({
		queryKey: ["counter-qr", store.id],
		queryFn: () => counterQr(client, store.id, false),
	});
	const tables = useQuery({
		queryKey: ["table-qr", store.id],
		queryFn: () =>
			rpc<TableLinks>(client, "table_qr_links", { p_store: store.id }),
	});
	const target: QrTarget = tables.data?.target ?? "zalo";
	const setTarget = async (next: QrTarget) => {
		try {
			await rpc(client, "manager_set_table_qr_target", {
				p_store: store.id,
				p_target: next,
			});
			show(t("qr.targetSaved"));
			await tables.refetch();
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.forbidden
						? "common.forbidden"
						: "common.failed",
				),
			);
		}
	};
	const rotateCounter = async () => {
		try {
			await counterQr(client, store.id, true);
			show(t("qr.rotated"));
			await counter.refetch();
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.forbidden
						? "common.forbidden"
						: "common.failed",
				),
			);
		} finally {
			setConfirm(null);
		}
	};
	const rotateTable = async (id: string) => {
		try {
			await rpc(client, "rotate_table_qr", { p_table: id });
			show(t("qr.rotated"));
			await tables.refetch();
		} catch {
			show(t("common.failed"));
		} finally {
			setConfirm(null);
		}
	};
	return (
		<div className="mx-auto flex max-w-5xl flex-col gap-4">
			<PageTitle
				aside={
					<button
						type="button"
						className={`${button.secondary} print:hidden`}
						onClick={() => window.print()}
					>
						<PrinterIcon />
						{t("qr.print")}
					</button>
				}
			>
				{t("qr.title")}
			</PageTitle>
			<section
				className={`${card} flex flex-col items-center gap-3 p-5 text-center sm:flex-row sm:text-left`}
				data-testid="counter-qr"
			>
				{counter.data === undefined ? (
					<Loading label={t("app.loading")} />
				) : (
					<>
						<QrCode
							payload={counterQrAddress(
								window.location.origin,
								counter.data.token,
								import.meta.env.BASE_URL,
							)}
							label={t("qr.counterLabel")}
							testId="counter-qr-code"
						/>
						<div className="flex flex-col gap-2">
							<h2 className="text-xl font-extrabold">{t("qr.counterTitle")}</h2>
							<p className="text-body text-ink-muted">{t("qr.counterLead")}</p>
							<p
								className="font-mono text-lg font-bold break-all"
								data-testid="counter-qr-token"
							>
								{counter.data.token}
							</p>
							<button
								type="button"
								className={`${button.danger} print:hidden`}
								onClick={() => setConfirm("counter")}
								data-testid="rotate-counter"
							>
								{confirm === "counter" ? t("qr.confirmRotate") : t("qr.rotate")}
							</button>
							{confirm === "counter" ? (
								<button
									type="button"
									className={button.destructive}
									onClick={() => void rotateCounter()}
									data-testid="rotate-counter-confirm"
								>
									{t("qr.rotateNow")}
								</button>
							) : null}
						</div>
					</>
				)}
			</section>
			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-extrabold">{t("qr.tablesTitle")}</h2>
				<fieldset
					className="flex flex-col gap-2 print:hidden"
					data-testid="qr-target"
				>
					<legend className="font-bold">{t("qr.target")}</legend>
					<div className="flex flex-wrap gap-2">
						{TARGETS.map((value) => (
							<button
								key={value}
								type="button"
								aria-pressed={target === value}
								className={`min-h-12 rounded-control px-4 font-bold focus-visible:outline-2 focus-visible:outline-focus ${
									target === value
										? "bg-inverse text-inverse-ink"
										: "bg-surface-sunken text-ink"
								}`}
								onClick={() =>
									target === value ? undefined : void setTarget(value)
								}
								data-testid={`qr-target-${value}`}
							>
								{t(`qr.targets.${value}`)}
							</button>
						))}
					</div>
					<p className="text-sm text-ink-muted">{t("qr.targetLead")}</p>
				</fieldset>
				{tables.data?.missing && target !== "web" ? (
					<PlainNote tone="warning">{t("qr.missing")}</PlainNote>
				) : null}
				{tables.data?.web_missing && target !== "zalo" ? (
					<PlainNote tone="warning" testId="qr-web-missing">
						{t(`qr.webMissing.${tables.data.web_missing}`)}
					</PlainNote>
				) : null}
				<ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
					{(tables.data?.tables ?? [])
						.filter((table) => table.active)
						.map((table) => (
							<li
								key={table.id}
								className={`${card} flex flex-col items-center gap-2 p-4 text-center break-inside-avoid`}
								data-testid="table-qr"
							>
								<p className="text-lg font-extrabold">{table.label}</p>
								{cardCodes(table, target).length === 0 ? (
									<PlainNote>{t("qr.noLink")}</PlainNote>
								) : (
									<div className="flex flex-wrap justify-center gap-3">
										{cardCodes(table, target).map((code) => (
											<figure
												key={code.kind}
												className="flex flex-col items-center gap-1"
												data-testid="table-qr-code"
												data-kind={code.kind}
												data-link={code.link}
											>
												<QrCode
													payload={code.link}
													label={t(
														code.kind === "web"
															? "qr.tableLabelWeb"
															: "qr.tableLabel",
														{
															table: table.label,
														},
													)}
													size={target === "both" ? 128 : 160}
												/>
												{target === "both" ? (
													<figcaption className="text-sm font-bold">
														{t(`qr.targets.${code.kind}`)}
													</figcaption>
												) : null}
											</figure>
										))}
									</div>
								)}
								<button
									type="button"
									className={`${button.quiet} print:hidden`}
									onClick={() =>
										confirm === table.id
											? void rotateTable(table.id)
											: setConfirm(table.id)
									}
								>
									{confirm === table.id ? t("qr.rotateNow") : t("qr.rotate")}
								</button>
							</li>
						))}
				</ul>
			</section>
		</div>
	);
}
