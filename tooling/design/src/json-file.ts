import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { z } from "zod";

/** Reads a JSON file in the repo and narrows it with a schema; missing, invalid JSON, and schema mismatch are returned separately, never thrown. */
export type JsonRead<T> =
  | { status: "ok"; data: T }
  | { status: "missing" }
  | { status: "invalid"; problems: string[] };

/** zod issue paths are written as `entries[0].platform`; issues at the root are written as `(root)`. */
export function issuePath(path: readonly PropertyKey[]): string {
  const text = path
    .map((key, index) =>
      typeof key === "number" ? `[${key}]` : `${index === 0 ? "" : "."}${String(key)}`,
    )
    .join("");
  return text || "(root)";
}

/** `path` is relative to the repo root; issue messages start with it. */
export function readJsonFile<Schema extends z.ZodType>(
  root: string,
  path: string,
  schema: Schema,
): JsonRead<z.output<Schema>> {
  const file = join(root, path);
  if (!existsSync(file)) return { status: "missing" };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { status: "invalid", problems: [`${path} is not valid JSON: ${String(error)}`] };
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { status: "ok", data: parsed.data };
  return {
    status: "invalid",
    problems: parsed.error.issues.map(
      (issue) => `${path} ${issuePath(issue.path)}: ${issue.message}`,
    ),
  };
}
