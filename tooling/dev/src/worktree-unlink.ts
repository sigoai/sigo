import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  loadAccountLink,
  loadEnvironmentId,
  LoginServiceError,
  unlinkEnvironmentWithToken,
} from "@sigo/environment/server";

import { readEnvLocal } from "./dev-environment.ts";

// `node --import ./tooling/dev/src/source-hooks.ts tooling/dev/src/worktree-unlink.ts <worktree-root>` (SIGO-539):
// run by `worktree-manager.sh remove` before a worktree is deleted, so the computer that `pnpm dev:desktop --agent`
// linked from it is released from the account's Environment quota. It never fails the removal: every outcome is a
// notice or a warning on stderr and the exit code is 0. The token is read from `.env.local` or the shell and never printed.

const MANUAL = "Remove it manually in Settings -> My computers.";
const NEVER_LINKED = "Skipped computer unlink: this worktree never linked a computer.";

/** Unlink the computer of the worktree at `root`; returns the line to print. */
export async function unlinkWorktreeComputer(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const stateDirectory = join(root, ".scratch/dev/state");
  // Loading the identity would create a new one; a worktree without state never linked a computer.
  if (!existsSync(join(stateDirectory, "environment.sqlite"))) return NEVER_LINKED;
  const token = readEnvLocal(root, env)["SIGO_TOKEN"]?.trim();
  if (!token) return "Skipped computer unlink: no SIGO_TOKEN in .env.local or the shell.";

  let computer = "this worktree's computer";
  try {
    const link = loadAccountLink(stateDirectory);
    if (!link || link.unlinkedAt) return NEVER_LINKED;
    const service = link.service;
    computer = `computer ${loadEnvironmentId(stateDirectory)} on ${service}`;
    const warn = (reason: string) => `Warning: could not unlink ${computer} (${reason}). ${MANUAL}`;
    const outcome = await unlinkEnvironmentWithToken({ token, stateDirectory });
    switch (outcome.kind) {
      case "unlinked":
        return `Unlinked ${computer}.`;
      case "not_linked":
        return NEVER_LINKED;
      case "gone":
        return `Skipped computer unlink: the computer is no longer linked on ${service}.`;
      case "wrong_account":
        return `Skipped computer unlink: SIGO_TOKEN belongs to another account than ${computer}. ${MANUAL}`;
      case "invalid_token":
        return warn(`SIGO_TOKEN is ${outcome.reason === "checksum" ? "mistyped" : "malformed"}`);
      case "token_rejected":
        return warn("token rejected: expired or revoked");
      case "rate_limited":
        return warn("rate limited: try again in a minute");
      case "link_changed":
        return warn("the link changed meanwhile");
    }
  } catch (error) {
    // Only LoginServiceError messages are ours; anything else (fetch TypeError, sqlite) may carry unrelated detail.
    const reason = error instanceof LoginServiceError ? error.message : "Service unreachable";
    return `Warning: could not unlink ${computer} (${reason}). ${MANUAL}`;
  }
}

if (import.meta.main) {
  const root = process.argv[2];
  if (!root) {
    process.stderr.write("Usage: worktree-unlink.ts <worktree-root>\n");
    process.exit(2);
  }
  process.stderr.write(`${await unlinkWorktreeComputer(resolve(root), process.env)}\n`);
}
