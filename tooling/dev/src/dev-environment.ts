import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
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

/** The daemon and the Service both cut a computer name at this length. */
const MAX_COMPUTER_NAME = 64;

/**
 * The name of every dev Environment (decision 0185): this computer and the worktree, `main` for the primary checkout.
 * A long computer name gives way, so that two worktrees always read differently.
 */
export function devComputerName(root: string, computer: string): string {
  // `.git` is a directory only in the primary checkout; a linked worktree has a file.
  const primary = statSync(join(root, ".git"), { throwIfNoEntry: false })?.isDirectory() === true;
  const suffix = ` (${characters(primary ? "main" : basename(root), MAX_COMPUTER_NAME - 4)})`;
  return `${characters(computer, MAX_COMPUTER_NAME - Array.from(suffix).length).trimEnd()}${suffix}`;
}

function characters(text: string, count: number) {
  return Array.from(text).slice(0, count).join("");
}

/** The name the owner gave this computer, as macOS shows it, or its hostname. */
export function thisComputerName(): string {
  if (process.platform === "darwin") {
    try {
      const name = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8" }).trim();
      if (name) return name;
    } catch {
      // Not set on this Mac: use the hostname.
    }
  }
  return hostname().replace(/\.local$/, "");
}

/**
 * Host daemon child environment: no SIGO_TOKEN, and always the name of this dev Environment, whatever the shell exports.
 * Built for the fork, so neither this process's nor the child's environment is mutated.
 */
export function hostDaemonChildEnvironment(
  env: NodeJS.ProcessEnv,
  computerName: string,
): NodeJS.ProcessEnv {
  return { ...withoutToken(env), SIGO_COMPUTER_NAME: computerName };
}
