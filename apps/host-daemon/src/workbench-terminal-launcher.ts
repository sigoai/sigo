import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix } from "node:path";

import type { CoreSession } from "@sigo/environment/server";
import type { TerminalLauncher } from "@sigo/layout/server";
import { CLAUDE_SETTINGS_SCRIPT, claudeArgsFromSettings } from "@sigo/model-access/contract";
import { z } from "zod";

import type { WorkbenchRepositories } from "./workbench-contract.ts";
import { projectSpaceRepositories } from "./workbench-repositories.ts";

/** Timeout waiting on core when reclaiming a terminal that failed to enter the layout; independent of request lifetime. */
export const RECLAIM_TIMEOUT_MS: number = 10_000;

/** Timeout for post-close terminal cleanup: ending or clearing labels must not stall the layout receipt. */
export const CLOSE_TIMEOUT_MS: number = 10_000;

const coreCwd = z.string().min(1).max(4096).nullish();
const terminalCwdSchema = z.object({
  cwd: coreCwd,
  foreground: z.object({ cwd: coreCwd }).nullish(),
});

/**
 * Launch placement for new terminals on a core (ADR-0008): worktree identifiers normally come only from the
 * Space's repository projection; when opening a checkout that has no Space yet from the worktree entry point,
 * `space` is null and `worktree` is the target-machine checkout directory, which must be verified to exist as
 * a local directory and rejected instead of falling back to home if missing (SIGO-199 review K2).
 */
export function coreTerminalLauncher(
  core: Pick<CoreSession, "run" | "kill" | "terminal" | "machine">,
  repositories: WorkbenchRepositories | undefined,
  coreId: string,
  signal: AbortSignal,
  home: string = homedir(),
): TerminalLauncher {
  const machine = core.machine;
  /** Directory check on target machine: `stat` locally, or `test -d` over core for `hc machine`. */
  async function directory(path: string): Promise<boolean> {
    if (!machine) {
      try {
        return (await stat(path)).isDirectory();
      } catch {
        return false;
      }
    }
    try {
      const result = await machine.exec(
        { argv: ["test", "-d", path], timeoutSeconds: 5 },
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      );
      return result.code === 0;
    } catch {
      return false;
    }
  }
  const target = { coreId, ...(machine && { machine }) };
  const projector = repositories ? repositories.projectorFor(target) : undefined;
  /** Default placement when no directory is available: login user's home for local core, or delegated to remote core (which knows its own home). */
  const fallback = machine ? null : home;
  return {
    async cwd(space, worktree) {
      if (!space) {
        if (worktree === null) return fallback;
        return (await directory(worktree)) ? worktree : undefined;
      }
      const projection = projector
        ? (await projectSpaceRepositories(repositories!, target, { spaces: [space] }, signal))
            .repositories[space.id]
        : undefined;
      if (!projection) return worktree === null ? fallback : undefined;
      return projection.worktrees.find(({ path }) => path === worktree)?.path;
    },
    // "+" carries the focused terminal's actual cwd on the target machine: still verify it is a directory on that machine, falling back to home if unavailable.
    async folder(path) {
      return (await directory(path)) ? path : undefined;
    },
    async terminalCwd(address) {
      const facts = terminalCwdSchema.safeParse(
        await core.terminal(address, signal).catch(() => undefined),
      );
      const cwd = facts.data?.foreground?.cwd ?? facts.data?.cwd;
      return cwd && (await directory(cwd)) ? cwd : undefined;
    },
    async spaceCwd(space) {
      if (repositories) {
        const projected = await projectSpaceRepositories(
          repositories,
          target,
          { spaces: [space] },
          signal,
        );
        const checkout = projected.repositories[space.id]?.checkout.path;
        if (checkout && (await directory(checkout))) return checkout;
        const place = projected.places[space.id];
        if (place && (await directory(place))) return place;
      }
      const folder = typeof space.folder === "string" ? space.folder.trim() : "";
      return folder && (await directory(folder)) ? folder : undefined;
    },
    async homeDirectory() {
      if (!machine) return home;
      const result = await machine
        .exec(
          { argv: ["printenv", "HOME"], timeoutSeconds: 5 },
          AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        )
        .catch(() => undefined);
      const path = result?.stdout.toString("utf8").trimEnd();
      return result?.code === 0 && path && posix.isAbsolute(path) ? path : undefined;
    },
    // Claude Code gets Sigo's status line for its Agent limits, wrapping the person's own (ADR-0053).
    async agentLaunch(preset, cwd) {
      if (preset !== "claude") return undefined;
      const script = ["-c", CLAUDE_SETTINGS_SCRIPT, "sh", cwd ?? ""];
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      const stdout = machine
        ? await machine
            .exec({ argv: ["/bin/sh", ...script], timeoutSeconds: 5 }, deadline)
            .then((result) => (result.code === 0 ? result.stdout.toString("utf8") : undefined))
            .catch(() => undefined)
        : await new Promise<string | undefined>((resolve) => {
            execFile("/bin/sh", script, { signal: deadline }, (error, output) =>
              resolve(error ? undefined : output),
            );
          });
      const args = stdout === undefined ? undefined : claudeArgsFromSettings(stdout);
      return args && { args, labels: {} };
    },
    async addWorktree(base, request) {
      if (!projector) return { rejected: "failed" };
      const added = await projector.addWorktree(base, request, signal);
      return added.kind === "added" ? { cwd: added.path } : { rejected: added.reason };
    },
    async run({ argv, cwd, fallbackCwd, targetLoginShell, labels }) {
      const address = await core.run(
        {
          // Empty argv asks the target core to choose its own login shell.
          argv: machine && targetLoginShell ? [] : argv,
          cwd,
          name: null,
          labels,
          keep: false,
          ...(fallbackCwd !== undefined && { fallbackCwd }),
        },
        signal,
      );
      // Record the actual launch directory (`terminal.get`'s `cwd`) in the Space's `folder`; fall back to the requested directory if facts cannot be read.
      const facts = await core.terminal(address, signal).catch(() => undefined);
      const actual =
        typeof facts === "object" &&
        facts !== null &&
        "cwd" in facts &&
        typeof facts.cwd === "string"
          ? facts.cwd
          : cwd;
      return { address, cwd: actual };
    },
    // Reclaim must finish even after the caller request aborts (device disconnect, session expiry); do not reuse the request signal.
    kill: (address) => core.kill(address, AbortSignal.timeout(RECLAIM_TIMEOUT_MS)),
  };
}
