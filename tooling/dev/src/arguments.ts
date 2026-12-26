import { isAbsolute } from "node:path";

import { databasesOf, STATE_NAMESPACES } from "./state-namespaces.ts";

// Arguments for `pnpm dev`. Connects to the daily core by default to inspect real terminal data; `--dev-core`, `--isolated`, and `--core` are mutually exclusive.

export type CoreChoice =
  | { kind: "daily" }
  | { kind: "shared" }
  | { kind: "isolated" }
  | { kind: "explicit"; socket: string };

export interface DevArguments {
  core: CoreChoice;
  /** Whether to open the page in a browser after startup. */
  open: boolean;
  /** Also launch the native Desktop window. */
  desktop: boolean;
  /** Reuse the original agent mode and worktree state. */
  agent: boolean;
  /** Explicit Desktop login choice. With no choice, Desktop can restore an existing session. */
  login?: "pat" | "none";
  /** State namespaces whose databases are deleted before startup. */
  resetState?: readonly string[];
}

export const DEV_USAGE = `Usage: pnpm dev [--dev-core | --isolated | --core <socket>] [--no-open] [--desktop] [--login | --no-login | --agent] [--reset-state <namespace>]

  (default)         Connect to the daily core (herdr-core default session) for real terminals; neither started nor stopped
  --dev-core        Connect to the shared dev core (session sigo-dev), starting it if needed; kept running on exit
  --isolated        Start a disposable isolated core for this instance and remove it on exit
  --core <socket>   Connect to an explicit core socket (absolute path), e.g. another session or newer core
  --no-open         Do not open the browser automatically
  --desktop         Also launch the desktop window (pnpm dev:desktop = pnpm dev --desktop --no-open)
  --login           Sign in to Desktop with SIGO_TOKEN from .env.local or the shell in a dedicated dev profile
                    (default Service: staging; override with SIGO_SERVICE_ORIGIN)
  --no-login        Start Desktop signed out with temporary local state and an in-memory Keychain
  --agent           Sign in with SIGO_TOKEN using the original worktree profile
                    All three login flags imply --desktop --no-open
  --reset-state <namespace>
                    Delete the database of this instance that holds the namespace, then start; use it after Migration drift.
                    bots, connectors, model-access, routines, skills and tasks share one database and are deleted together.
                    Can be repeated. Namespaces: ${STATE_NAMESPACES.join(", ")}

Shared dev core status and lifecycle: pnpm dev:core status | stop`;

export class DevUsageError extends Error {}

const RESET_STATE = "--reset-state";

/** The arguments without `--reset-state` and the `--` that pnpm passes through. */
export function withoutStateReset(argv: readonly string[]): string[] {
  return argv.filter(
    (argument, index) =>
      argument !== "--" &&
      argument !== RESET_STATE &&
      argv[index - 1] !== RESET_STATE &&
      !argument.startsWith(`${RESET_STATE}=`),
  );
}

export function parseDevArguments(argv: readonly string[]): DevArguments {
  let core: CoreChoice = { kind: "daily" };
  let temporary = false;
  let chosen = false;
  let open = true;
  let desktop = false;
  let agent = false;
  let login: DevArguments["login"];
  const resetState: string[] = [];
  const choose = (choice: CoreChoice) => {
    if (chosen)
      throw new DevUsageError("Only one of --dev-core, --isolated, or --core may be specified.");
    chosen = true;
    core = choice;
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    // pnpm passes through the `--` from `pnpm dev -- --isolated` verbatim.
    if (argument === "--") continue;
    if (argument === "--dev-core") choose({ kind: "shared" });
    else if (argument === "--isolated") {
      choose({ kind: "isolated" });
      temporary = true;
    } else if (argument === "--no-open") open = false;
    else if (argument === "--desktop") desktop = true;
    else if (argument === "--agent") agent = true;
    else if (argument === "--login" || argument === "--no-login") {
      const choice = argument === "--login" ? "pat" : "none";
      if (login && login !== choice)
        throw new DevUsageError("Choose only one of --login, --no-login, and --agent.");
      login = choice;
    } else if (argument === "--core" || argument?.startsWith("--core=")) {
      const socket = argument === "--core" ? argv[++index] : argument.slice("--core=".length);
      if (!socket || !isAbsolute(socket))
        throw new DevUsageError("--core requires an absolute path to the core socket.");
      choose({ kind: "explicit", socket });
    } else if (argument === RESET_STATE || argument?.startsWith(`${RESET_STATE}=`)) {
      const namespace =
        argument === RESET_STATE ? argv[++index] : argument.slice(`${RESET_STATE}=`.length);
      if (!namespace || !databasesOf([namespace]))
        throw new DevUsageError(
          `${namespace ? `Unknown state namespace: ${namespace}.` : `${RESET_STATE} requires a namespace.`} Choose one of: ${STATE_NAMESPACES.join(", ")}`,
        );
      resetState.push(namespace);
    } else throw new DevUsageError(`Unknown argument: ${argument}`);
  }
  if (agent && login) {
    throw new DevUsageError("Choose only one of --login, --no-login, and --agent.");
  }
  if (resetState.length > 0 && (temporary || login === "none"))
    throw new DevUsageError(
      `${RESET_STATE} cannot be used with --isolated or --no-login: they always start with new, temporary state.`,
    );
  if (agent || login) {
    desktop = true;
    open = false;
  }
  return {
    core,
    open,
    desktop,
    agent,
    ...(login && { login }),
    ...(resetState.length > 0 && { resetState }),
  };
}
