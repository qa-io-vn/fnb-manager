import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ConfigError } from "../config/errors.js";
import { SYSTEM_ID } from "./manifest.js";

// config/systems.json lists the deployed systems and nothing else: an id and
// the GitHub Environment that holds its secrets. It names no brand, POS or
// mode: the brands of a system come from that system's own rows.

export const SYSTEMS_FILE = ["config", "systems.json"] as const;

export const systemsSchema = z
	.object({
		systems: z
			.array(
				z
					.object({
						id: z.string().regex(SYSTEM_ID),
						environment: z.string(),
					})
					.strict(),
			)
			.min(1),
	})
	.strict()
	.superRefine((file, context) => {
		const seen = new Set<string>();
		file.systems.forEach((system, index) => {
			if (system.environment !== `system-${system.id}`) {
				context.addIssue({
					code: "custom",
					path: ["systems", index, "environment"],
					message: "must be system-<id>",
				});
			}
			if (seen.has(system.id)) {
				context.addIssue({
					code: "custom",
					path: ["systems", index, "id"],
					message: "is listed twice",
				});
			}
			seen.add(system.id);
		});
	});

export type SystemsFile = z.infer<typeof systemsSchema>;

export function parseSystems(text: string): SystemsFile {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new ConfigError("config/systems.json is not valid JSON");
	}
	const parsed = systemsSchema.safeParse(value);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new ConfigError(
			`config/systems.json: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "is invalid"}`.trim(),
		);
	}
	return parsed.data;
}

export function loadSystems(rootDir: string): SystemsFile {
	let text: string;
	try {
		text = readFileSync(join(rootDir, ...SYSTEMS_FILE), "utf8");
	} catch {
		throw new ConfigError("config/systems.json could not be read");
	}
	return parseSystems(text);
}
