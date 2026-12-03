import type { SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { useSystems } from "../../auth/session";
import { Button } from "../../components/ui/button";
import { cn } from "../../components/ui/cn";
import type { TenantRow } from "../../data/row-source";

import { useT } from "../../i18n";
import { hasStoredSession } from "../../lib/supabase";
import { type SystemEntry, systemShortName } from "../../lib/systems";

export type TenantRole = "owner" | "manager" | "staff" | "viewer";

export interface ShopRow {
	readonly tenant: TenantRow;
	readonly role: TenantRole | null;
}

/** What the switcher shows for one system (design 1.5; decision table in switcher-rows.test.tsx). */
export type SystemRows =
	| { readonly kind: "loading" }
	| { readonly kind: "signed-out" }
	| { readonly kind: "failed" }
	| { readonly kind: "no-access" }
	| { readonly kind: "shops"; readonly shops: readonly ShopRow[] };

const ROLES = new Set<string>(["owner", "manager", "staff", "viewer"]);

async function readShops(
	client: SupabaseClient,
	userId: string,
): Promise<ShopRow[]> {
	const { createSupabaseRowSource } = await import(
		"../../data/supabase-row-source"
	);
	const source = createSupabaseRowSource(client);
	const [tenants, members] = await Promise.all([
		source.tenants(),
		client
			.from("tenant_members")
			.select("tenant_id,role")
			.eq("user_id", userId),
	]);
	const roles = new Map<string, TenantRole>();
	for (const row of (members.data ?? []) as {
		tenant_id: unknown;
		role: unknown;
	}[]) {
		if (typeof row.tenant_id === "string" && ROLES.has(String(row.role))) {
			roles.set(row.tenant_id, row.role as TenantRole);
		}
	}
	return tenants.map((tenant) => ({
		tenant,
		role: roles.get(tenant.id) ?? null,
	}));
}

/** The rows of every system: a signed-in one is asked for its tenants with its own client, a signed-out one is not. */
export function useSystemRows(): ReadonlyMap<string, SystemRows> {
	const { systems, slot, ensure } = useSystems();
	const [rows, setRows] = useState<ReadonlyMap<string, SystemRows>>(
		() => new Map(),
	);
	useEffect(() => {
		let current = true;
		const put = (id: string, value: SystemRows) =>
			current && setRows((previous) => new Map(previous).set(id, value));
		for (const system of systems) {
			const known = slot(system.id);
			if (!known.loaded && !hasStoredSession(system)) {
				put(system.id, { kind: "signed-out" });
				continue;
			}
			if (!known.loaded) {
				void ensure(system.id);
				continue;
			}
			if (known.clientFailed) put(system.id, { kind: "failed" });
			else if (known.status === "signed-out")
				put(system.id, { kind: "signed-out" });
			else if (known.status === "signed-in" && known.client && known.session) {
				readShops(known.client, known.session.user.id).then(
					(shops) =>
						put(
							system.id,
							shops.length === 0
								? { kind: "no-access" }
								: { kind: "shops", shops },
						),
					() => put(system.id, { kind: "failed" }),
				);
			}
		}
		return () => {
			current = false;
		};
		// slot is a new function on every sign-in or sign-out of any system (the provider's session version)
	}, [systems, slot, ensure]);
	return rows;
}

function SystemGroup({
	system,
	rows,
	selectedTenantId,
	onDone,
}: {
	system: SystemEntry;
	rows: SystemRows;
	selectedTenantId: string | null;
	onDone: () => void;
}) {
	const t = useT();
	const { active, activate, signOutSystem } = useSystems();
	const name = systemShortName(system);
	const isActive = active?.id === system.id;
	const headingId = `switcher-system-${system.id}`;
	return (
		<section
			aria-labelledby={headingId}
			className="py-1"
			data-testid="switcher-system"
			data-system={system.id}
		>
			<h3
				id={headingId}
				className="px-2 py-1 text-xs font-semibold uppercase text-ink-muted"
			>
				{name}
			</h3>
			{rows.kind === "loading" ? (
				<p role="status" className="px-2 py-2 text-sm text-ink-muted">
					{t("shell.system.loading")}
				</p>
			) : null}
			{rows.kind === "failed" ? (
				<p className="px-2 py-2 text-sm text-negative">
					{t("shell.system.failed")}
				</p>
			) : null}
			{rows.kind === "signed-out" ? (
				<button
					type="button"
					className="flex min-h-11 w-full items-center rounded px-2 text-left hover:bg-surface-sunken"
					onClick={() => {
						activate(system.id);
						onDone();
					}}
					data-testid="switcher-sign-in"
				>
					{t("shell.system.signIn", { system: name })}
				</button>
			) : null}
			{rows.kind === "no-access" ? (
				<div className="flex min-h-11 items-center justify-between gap-2 px-2 text-ink-muted">
					<span aria-disabled="true" data-testid="switcher-no-access">
						{t("shell.system.noAccess")}
					</span>
					<Button
						tone="secondary"
						size="compact"
						onClick={() => void signOutSystem(system.id)}
					>
						{t("auth.signOut")}
					</Button>
				</div>
			) : null}
			{rows.kind === "shops" ? (
				<ul className="space-y-0.5">
					{rows.shops.map(({ tenant, role }) => {
						const selected = isActive && selectedTenantId === tenant.id;
						return (
							<li key={tenant.id}>
								<button
									type="button"
									aria-current={selected ? "true" : undefined}
									className={cn(
										"flex min-h-11 w-full items-center justify-between gap-2 rounded px-2 text-left hover:bg-surface-sunken",
										selected && "font-semibold",
									)}
									onClick={() => {
										if (!selected) activate(system.id, tenant.id);
										onDone();
									}}
									data-testid="switcher-shop"
									data-tenant={tenant.id}
								>
									<span className="truncate">{tenant.name}</span>
									{role ? (
										<span className="shrink-0 rounded border border-line px-1.5 text-xs text-ink-muted">
											{t(`shell.role.${role}`)}
										</span>
									) : null}
								</button>
							</li>
						);
					})}
				</ul>
			) : null}
			{rows.kind === "shops" ? (
				<button
					type="button"
					className="min-h-11 w-full rounded px-2 text-left text-sm text-ink-muted hover:bg-surface-sunken"
					onClick={() => void signOutSystem(system.id)}
					data-testid="switcher-sign-out"
				>
					{t("shell.system.signOut", { system: name })}
				</button>
			) : null}
		</section>
	);
}

export interface SwitcherProps {
	/** the active system's shown tenant */
	selectedTenantId: string | null;
	onDone: () => void;
}

/** Every system as a group of rows, then "sign out of all". */
export function SwitcherRows({ selectedTenantId, onDone }: SwitcherProps) {
	const t = useT();
	const { systems, signOutAll } = useSystems();
	const rows = useSystemRows();
	return (
		<div className="divide-y divide-line">
			{systems.map((system) => (
				<SystemGroup
					key={system.id}
					system={system}
					rows={rows.get(system.id) ?? { kind: "loading" }}
					selectedTenantId={selectedTenantId}
					onDone={onDone}
				/>
			))}
			<div className="pt-1">
				<button
					type="button"
					className="min-h-11 w-full rounded px-2 text-left text-sm hover:bg-surface-sunken"
					onClick={() => {
						void signOutAll();
						onDone();
					}}
					data-testid="switcher-sign-out-all"
				>
					{t("shell.system.signOutAll")}
				</button>
			</div>
		</div>
	);
}
