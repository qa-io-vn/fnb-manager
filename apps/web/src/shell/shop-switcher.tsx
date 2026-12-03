import { lazy, Suspense, useState } from "react";
import { useSystems } from "../auth/session";
import { cn } from "../components/ui/cn";
import { fieldVariants } from "../components/ui/field";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "../components/ui/popover";
import { useT } from "../i18n";
import { systemShortName } from "../lib/systems";
import { useTenantScope } from "../state/tenant-scope";

const SwitcherMenu = lazy(() =>
	import("./switcher/switcher-menu").then((module) => ({
		default: module.SwitcherMenu,
	})),
);
const SwitcherSheet = lazy(() =>
	import("./switcher/switcher-sheet").then((module) => ({
		default: module.SwitcherSheet,
	})),
);

const WIDE = "(min-width: 1024px)";

function isWide(): boolean {
	return typeof window.matchMedia === "function"
		? window.matchMedia(WIDE).matches
		: true;
}

/**
 * The shop switcher (design 1.5), shown when the page lists two systems or more; with one system the tenant picker
 * stays as it was. Closed, it is only this button (the active shop and, when its system has several tenants, the
 * system's name); the desktop menu and the phone sheet are lazy chunks loaded on first open.
 */
export function ShopSwitcher() {
	const t = useT();
	const { systems, active } = useSystems();
	const scope = useTenantScope();
	const [open, setOpen] = useState(false);
	const [wide, setWide] = useState(true);
	if (systems.length < 2 || active === null) return null;
	const systemName = systemShortName(active);
	const shopName = scope.status === "ready" ? scope.tenant.name : systemName;
	const showSystem =
		scope.status !== "ready" || scope.tenants.length > 1 || active.label !== "";
	const close = () => setOpen(false);
	const selectedTenantId = scope.status === "ready" ? scope.tenant.id : null;
	return (
		<Popover
			open={open && wide}
			onOpenChange={(next) => {
				if (next) setWide(isWide());
				setOpen(next);
			}}
		>
			<PopoverTrigger
				className={cn(fieldVariants({ kind: "trigger" }), "max-w-72")}
				aria-label={`${t("shell.shop.open")}: ${shopName}`}
				data-testid="shop-switcher"
				data-system={active.id}
			>
				<span
					aria-hidden="true"
					className="inline-flex h-6 min-w-6 px-1 shrink-0 items-center justify-center rounded-full border border-line text-xs font-semibold"
					data-accent={active.accent ?? undefined}
				>
					{active.id.slice(0, 3).toUpperCase()}
				</span>
				<span className="truncate font-semibold">{shopName}</span>
				{showSystem && shopName !== systemName ? (
					<span className="hidden truncate text-xs text-ink-muted sm:inline">
						{systemName}
					</span>
				) : null}
				<span aria-hidden="true">▾</span>
			</PopoverTrigger>
			{open && wide ? (
				<PopoverContent label={t("shell.shop")} className="w-80">
					<Suspense fallback={<p role="status">{t("shell.system.loading")}</p>}>
						<SwitcherMenu selectedTenantId={selectedTenantId} onDone={close} />
					</Suspense>
				</PopoverContent>
			) : null}
			{open && !wide ? (
				<Suspense fallback={null}>
					<SwitcherSheet selectedTenantId={selectedTenantId} onDone={close} />
				</Suspense>
			) : null}
		</Popover>
	);
}
