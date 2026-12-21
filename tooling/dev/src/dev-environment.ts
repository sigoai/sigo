import { chmodSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

// Desktop PAT sign-in reads the worktree's gitignored .env.local without adding its values to process.env.

/** Persistent per-worktree state directory for the default and Desktop PAT login profiles. */
export function devStateDirectory(root: string, profile: "default" | "login"): string {
  return join(root, ".scratch/dev", profile === "login" ? "login" : "state");
}

/** Owner-only disposable state directory for an isolated dev instance; never shared with another launcher. */
export function createDevInstanceStateDirectory(root: string, label: string): string {
  const parent = join(root, ".scratch/dev/instances");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const safeLabel = label.replaceAll(/[^A-Za-z0-9_-]/g, "-").slice(0, 32) || "instance";
  const directory = mkdtempSync(join(parent, `${safeLabel}-`));
  chmodSync(directory, 0o700);
  return directory;
}

/** Environment for agent mode: `<root>/.env.local` values overlaid by `env` (the shell wins); a missing file loads nothing. */
export function readEnvLocal(root: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  let text: string;
  try {
    text = readFileSync(join(root, ".env.local"), "utf8");
  } catch {
    // No .env.local in this worktree: rely on the shell environment.
    return { ...env };
  }
  const loaded = Object.fromEntries(
    Object.entries(parseEnv(text)).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  return { ...loaded, ...env };
}

/** Child process environment without SIGO_TOKEN (the token is for Desktop sign-in). */
export function withoutToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { SIGO_TOKEN: _token, ...rest } = env;
  return rest;
}

/**
 * Host daemon child environment: no SIGO_TOKEN, plus SIGO_COMPUTER_NAME when the dev runner names this computer (agent mode
 * names it after the worktree). Built for the fork, so neither this process's nor the child's environment is mutated.
 */
export function hostDaemonChildEnvironment(
  env: NodeJS.ProcessEnv,
  computerName: string | undefined,
): NodeJS.ProcessEnv {
  const child = withoutToken(env);
  return computerName ? { ...child, SIGO_COMPUTER_NAME: computerName } : child;
}
