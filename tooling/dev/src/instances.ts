import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import type { DevHome } from "./dev-core.ts";

// Running `pnpm dev` instances register at `<dev-home>/instances/<pid>.json`, which `pnpm dev:core status` reads to list core connections.
// Instances remove their registration on clean exit; stale entries left by SIGKILL are pruned on the next listing when the process is gone.

const instanceSchema = z.object({
  pid: z.number().int().positive(),
  /** Instance name: worktree directory name. */
  name: z.string(),
  branch: z.string(),
  worktree: z.string(),
  /** Page URL (without token). */
  page: z.string(),
  /** The Host daemon port. Retain the JSON key for dev instances from other checkouts. */
  companionPort: z.number().int(),
  core: z.object({ kind: z.enum(["daily", "shared", "isolated", "explicit"]), socket: z.string() }),
  startedAt: z.number(),
});

export type DevInstance = z.infer<typeof instanceSchema>;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // EPERM: process exists, just owned by another user.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** Register this instance; returns an unregister callback. */
export function registerInstance(home: DevHome, instance: DevInstance): () => void {
  mkdirSync(home.instances, { recursive: true, mode: 0o700 });
  const path = join(home.instances, `${instance.pid}.json`);
  // Write to a temporary file then rename so concurrent status reads never see partial content.
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(instance, null, 2), { mode: 0o600 });
  renameSync(temporary, path);
  return () => rmSync(path, { force: true });
}

/** List live instances ordered by start time, pruning entries whose process is dead or content is corrupt. */
export function listInstances(home: DevHome): DevInstance[] {
  let names: string[];
  try {
    names = readdirSync(home.instances);
  } catch {
    // No instances have registered yet.
    return [];
  }
  const instances: DevInstance[] = [];
  for (const name of names.filter((entry) => entry.endsWith(".json"))) {
    const path = join(home.instances, name);
    let parsed: ReturnType<typeof instanceSchema.safeParse> | undefined;
    try {
      parsed = instanceSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      // Partially read or already deleted: treat as a corrupt registration.
      parsed = undefined;
    }
    if (parsed?.success && alive(parsed.data.pid)) instances.push(parsed.data);
    else rmSync(path, { force: true });
  }
  return instances.toSorted((a, b) => a.startedAt - b.startedAt);
}
