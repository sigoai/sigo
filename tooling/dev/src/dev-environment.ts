import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

// `pnpm dev:desktop --agent` (SIGO-538): the worktree's gitignored `.env.local` carries SIGO_TOKEN (and optionally
// SIGO_SERVICE_ORIGIN). Values are read into a separate object, never into this process's environment, so only the
// Electron main process receives the token; the Host daemon child and Vite never see it.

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

/** Child process environment without SIGO_TOKEN (the token belongs to the Electron main process only). */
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
