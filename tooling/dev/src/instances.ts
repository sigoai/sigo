import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import type { DevHome } from "./dev-core.ts";

// Running `pnpm dev` instances register at `<dev-home>/instances/<pid>.json`, which `pnpm dev:core status` reads
// to identify every launcher's own state directory, core connection, Host daemon, and child processes.
// Instances remove their registration on clean exit; stale entries left by SIGKILL are pruned on the next listing.

const processStatusSchema = z.object({
  pid: z.number().int().positive(),
  version: z.string().min(1),
});

const instanceSchema = z.object({
  schemaVersion: z.literal(1),
  pid: z.number().int().positive(),
  /** Unique launcher identity, distinguishing concurrent instances from the same worktree. */
  instanceId: z.string().min(1),
  /** Instance name: worktree directory name. */
  name: z.string(),
  branch: z.string(),
  worktree: z.string(),
  /** Page URL (without token). */
  page: z.string(),
  /** The Host daemon port. Retain the JSON key for dev instances from other checkouts. */
  companionPort: z.number().int(),
  /** Owner-only Host daemon state directory for this launcher. */
  stateDirectory: z.string(),
  core: z.object({
    kind: z.enum(["daily", "shared", "isolated", "explicit"]),
    socket: z.string(),
    status: processStatusSchema.optional(),
  }),
  daemon: z.object({
    socket: z.string(),
    pid: z.number().int().positive(),
    version: z.string().min(1),
  }),
  desktop: z
    .object({
      pid: z.number().int().positive(),
    })
    .optional(),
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

function writeInstance(home: DevHome, instance: DevInstance): string {
  mkdirSync(home.instances, { recursive: true, mode: 0o700 });
  const path = join(home.instances, `${instance.pid}.json`);
  // Write to a temporary file then rename so concurrent status reads never see partial content.
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(instance, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
  return path;
}

/** Register this instance; returns an unregister callback that removes only this instance's file. */
export function registerInstance(home: DevHome, instance: DevInstance): () => void {
  const path = writeInstance(home, instance);
  return () => rmSync(path, { force: true });
}

/** Replace this instance's registration after a child process restart. */
export function updateInstance(home: DevHome, instance: DevInstance): void {
  writeInstance(home, instance);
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

/** Human-readable diagnostic block identifying the owner, state directory, core, daemon, and desktop children. */
export function renderInstanceDiagnostics(instance: DevInstance): string {
  const lines = [
    `  instance ${instance.instanceId} (${instance.name}, branch ${instance.branch})`,
    `    owner pid ${instance.pid}, worktree ${instance.worktree}`,
    `    page ${instance.page}`,
    `    state dir ${instance.stateDirectory}`,
    `    core ${instance.core.kind}${
      instance.core.status
        ? ` pid ${instance.core.status.pid} version ${instance.core.status.version}`
        : " pid unknown version unknown"
    } socket ${instance.core.socket}`,
    `    host daemon pid ${instance.daemon.pid} version ${instance.daemon.version} socket ${instance.daemon.socket}`,
  ];
  if (instance.desktop) lines.push(`    desktop pid ${instance.desktop.pid}`);
  return lines.join("\n");
}
