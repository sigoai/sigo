import { homedir } from "node:os";

import type { CoreSessions, EnvironmentTerminalDelta } from "@sigo/environment/server";
import { TERMINAL_NAME_LABEL, targetLoginArgv } from "@sigo/layout/server";
import {
  CODING_PLAN_SETUP,
  type CliSubscriptionKind,
  type StartCodingPlanSignInResponse,
} from "@sigo/model-access/contract";
import type { ModelAccessService } from "@sigo/model-access/server";
import { HERDR_SEEN_LABEL } from "@sigo/terminals/contract";

/** Marks a terminal Sigo opened to sign in to a coding plan; its value is the coding plan. */
export const SIGN_IN_TERMINAL_LABEL = "sigo.sign_in";

const CORE_RPC_TIMEOUT_MS = 15_000;

/** No local core to open the sign-in terminal on. */
export class SignInCoreUnavailable extends Error {
  constructor(options?: ErrorOptions) {
    super("No reachable herdr-core on this computer.", options);
    this.name = "SignInCoreUnavailable";
  }
}

const keyOf = (coreId: string, address: string) => `${coreId}\u0000${address}`;

const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The login command line for the terminal: the agent discovery found, by its absolute path, with the agent's own
 * login arguments; by command name when discovery has no path, so the login shell's PATH still finds it. Standard
 * streams come back from 3, 4, 5 (`targetLoginArgv`), so the agent owns the terminal's PTY.
 */
function signInCommandLine(
  codingPlan: CliSubscriptionKind,
  executable: string | undefined,
): string {
  const [name = "", ...args] = CODING_PLAN_SETUP[codingPlan].signInCommand.split(" ");
  const program = executable ? shellQuote(executable) : name;
  return `${[program, ...args.map(shellQuote)].join(" ")} <&3 >&4 2>&5 3<&- 4>&- 5>&-`;
}

export interface CodingPlanSignIn {
  /** Start the sign-in terminal on this computer's local core; it outlives the request that asked for it. */
  open(codingPlan: CliSubscriptionKind): Promise<StartCodingPlanSignInResponse>;
  /** True while at least one coding-plan sign-in terminal is being watched. */
  hasActiveSignIn(): boolean;
  /** Refresh discovery whenever a sign-in terminal exits, until `signal` aborts. */
  start(signal: AbortSignal): Promise<void>;
}

/**
 * In-app sign-in to a coding plan (ADR-0057, decision 0122). herdr-core owns the terminal: Host daemon only starts it
 * with a label and watches the environment projection for it to finish or disappear, then runs host runtime discovery
 * again, which pushes the new Model readiness to every Bot.
 */
export function createCodingPlanSignIn(options: {
  readonly coreSessions: Pick<CoreSessions, "list">;
  readonly projection: NonNullable<CoreSessions["projection"]>;
  readonly modelAccess: ModelAccessService;
}): CodingPlanSignIn {
  /** Live sign-in terminals per core; `seen` once the projection listed it, so an early snapshot is not an exit. */
  const watched = new Map<string, { readonly coreId: string; seen: boolean }>();

  function exited(key: string): void {
    watched.delete(key);
    void options.modelAccess.refreshHostRuntimes({ fresh: true }).catch(() => undefined);
  }

  function handleDelta(delta: EnvironmentTerminalDelta): void {
    for (const [address, terminal] of delta.terminals) {
      if (terminal.labels?.[SIGN_IN_TERMINAL_LABEL] === undefined) continue;
      const key = keyOf(delta.coreId, address);
      if (terminal.state === "live") {
        watched.set(key, { coreId: delta.coreId, seen: true });
      } else if (watched.has(key)) {
        exited(key);
      }
    }
    for (const [key, entry] of watched) {
      if (entry.coreId !== delta.coreId) continue;
      if (delta.removed) {
        watched.delete(key);
        continue;
      }
      const address = key.slice(entry.coreId.length + 1);
      if (entry.seen && !delta.terminals.has(address)) exited(key);
    }
  }

  return {
    async open(codingPlan) {
      const deadline = AbortSignal.timeout(CORE_RPC_TIMEOUT_MS);
      const cores = await options.coreSessions
        .list(deadline, { refresh: true })
        .catch((error: unknown) => {
          throw new SignInCoreUnavailable({ cause: error });
        });
      const core = cores.find((candidate) => !candidate.machine);
      if (!core) throw new SignInCoreUnavailable();
      const executable = options.modelAccess
        .listCliDetections()
        .find((agent) => agent.id === codingPlan)?.executablePath;
      const setup = CODING_PLAN_SETUP[codingPlan];
      const address = await core.run(
        {
          argv: targetLoginArgv(signInCommandLine(codingPlan, executable)),
          cwd: homedir(),
          name: null,
          labels: {
            [SIGN_IN_TERMINAL_LABEL]: codingPlan,
            [TERMINAL_NAME_LABEL]: `Sign in to ${setup.displayName}`,
            [HERDR_SEEN_LABEL]: "0",
          },
          keep: false,
        },
        deadline,
      );
      const key = keyOf(core.coreId, address);
      if (!watched.has(key)) watched.set(key, { coreId: core.coreId, seen: false });
      return { terminal: { coreId: core.coreId, address }, command: setup.signInCommand };
    },

    hasActiveSignIn: () => watched.size > 0,

    async start(signal) {
      const unsubscribe = options.projection.subscribeDeltas(handleDelta);
      try {
        await new Promise<void>((resolve) => {
          if (signal.aborted) return resolve();
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      } finally {
        unsubscribe();
      }
    },
  };
}
