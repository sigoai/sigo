import { isAbsolute } from "node:path";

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
  /** Also launch the desktop window (Electron loads this instance's Vite and connects to its Host daemon). */
  desktop: boolean;
  /** Agent mode (SIGO-538): Desktop signs in with SIGO_TOKEN and prints a READY line with its CDP endpoint; implies `--desktop --no-open`. */
  agent: boolean;
}

export const DEV_USAGE = `Usage: pnpm dev [--dev-core | --isolated | --core <socket>] [--no-open] [--desktop] [--agent]

  (default)         Connect to the daily core (herdr-core default session) for real terminals; neither started nor stopped
  --dev-core        Connect to the shared dev core (session sigo-dev), starting it if needed; kept running on exit
  --isolated        Start a disposable isolated core for this instance and remove it on exit
  --core <socket>   Connect to an explicit core socket (absolute path), e.g. another session or newer core
  --no-open         Do not open the browser automatically
  --desktop         Also launch the desktop window (pnpm dev:desktop = pnpm dev --desktop --no-open)
  --agent           Desktop signs in with SIGO_TOKEN from .env.local or the shell (default Service: staging,
                    override with SIGO_SERVICE_ORIGIN) and prints READY service=... account=... cdp=...; implies --desktop

Shared dev core status and lifecycle: pnpm dev:core status | stop`;

export class DevUsageError extends Error {}

export function parseDevArguments(argv: readonly string[]): DevArguments {
  let core: CoreChoice = { kind: "daily" };
  let chosen = false;
  let open = true;
  let desktop = false;
  let agent = false;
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
    else if (argument === "--isolated") choose({ kind: "isolated" });
    else if (argument === "--no-open") open = false;
    else if (argument === "--desktop") desktop = true;
    else if (argument === "--agent") agent = true;
    else if (argument === "--core" || argument?.startsWith("--core=")) {
      const socket = argument === "--core" ? argv[++index] : argument.slice("--core=".length);
      if (!socket || !isAbsolute(socket))
        throw new DevUsageError("--core requires an absolute path to the core socket.");
      choose({ kind: "explicit", socket });
    } else throw new DevUsageError(`Unknown argument: ${argument}`);
  }
  if (agent) {
    desktop = true;
    open = false;
  }
  return { core, open, desktop, agent };
}
