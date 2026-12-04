/**
 * The build's check of VITE_SYSTEMS (vite.config.ts): zod, so the message names what is wrong. It is never imported by
 * the app, so zod stays out of the start-up path; the run-time parser (systems.ts) applies the same rules, and
 * systems.test.ts runs both over one table of cases.
 */
import { z } from "zod";
import {
	isPublishableKey,
	MAX_LABEL_LENGTH,
	MAX_SYSTEMS,
	SYSTEM_ID,
	systemOrigin,
	TENANT_UUID,
} from "./systems.ts";

const entrySchema = z.strictObject({
	id: z
		.string()
		.regex(SYSTEM_ID, "id must be 1 to 16 of a-z, 0-9 and -")
		.refine((id) => id !== "demo", "id demo is reserved"),
	label: z
		.string()
		.max(MAX_LABEL_LENGTH)
		.refine((label) => label.trim() !== "", "label is empty"),
	url: z
		.string()
		.refine(
			(url) => systemOrigin(url) !== null,
			"url must be https (http only on a loopback host), with no credentials, path, query or fragment",
		),
	publishableKey: z
		.string()
		.refine(
			isPublishableKey,
			"publishableKey must be a publishable key (sb_publishable_… or an anon JWT); a secret or service_role key is refused",
		),
	defaultTenantId: z.string().regex(TENANT_UUID).nullable().optional(),
	accent: z
		.string()
		.regex(/^#[0-9a-f]{6}$/i)
		.nullable()
		.optional(),
});

export const systemsSchema = z
	.array(entrySchema)
	.min(1, "the list is empty")
	.max(MAX_SYSTEMS, `at most ${MAX_SYSTEMS} systems`)
	.superRefine((entries, context) => {
		const ids = new Set<string>();
		const origins = new Set<string>();
		for (const [index, entry] of entries.entries()) {
			if (ids.has(entry.id)) {
				context.addIssue({
					code: "custom",
					path: [index, "id"],
					message: "id listed twice",
				});
			}
			ids.add(entry.id);
			const origin = systemOrigin(entry.url);
			if (origin !== null && origins.has(origin)) {
				context.addIssue({
					code: "custom",
					path: [index, "url"],
					message: "url listed twice",
				});
			}
			if (origin !== null) origins.add(origin);
		}
	});

export type SystemsListInput = z.infer<typeof systemsSchema>;

/**
 * Validates the raw VITE_SYSTEMS text for the build. Returns the origins for the policy; throws with every problem
 * (by entry index and field, never the value: a key must not reach a build log).
 */
export function validateSystemsForBuild(raw: string): string[] {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error("VITE_SYSTEMS is not JSON");
	}
	const result = systemsSchema.safeParse(value);
	if (!result.success) {
		const problems = result.error.issues.map(
			(issue) => `${issue.path.join(".") || "(list)"}: ${issue.message}`,
		);
		throw new Error(`VITE_SYSTEMS is invalid: ${problems.join("; ")}`);
	}
	return result.data.map((entry) => systemOrigin(entry.url) as string);
}
