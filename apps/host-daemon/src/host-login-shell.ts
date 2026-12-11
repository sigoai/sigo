import {
  execFile,
  execFileSync,
  type ExecFileSyncOptionsWithStringEncoding,
} from "node:child_process";
import { userInfo } from "node:os";
import { isAbsolute } from "node:path";

import { targetLoginArgv } from "@sigo/layout/server";
import {
  probeHostRuntimes,
  type DetectedCliAgent,
  type HostRuntime,
  type LoginShellPort,
  type ModelAccessService,
} from "@sigo/model-access/server";
import type { CliLaunch, CliLaunchRequest } from "@sigo/pi-brain-adapter";

import type { LocalHostRuntimes } from "./workbench.ts";

/** Variables a login shell starts from; everything else, `PATH` included, comes from the person's profiles. */
const PASSED_VARIABLES = [
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
] as const;

/** System directories the login shell starts with before its profiles extend `PATH`. */
const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

// Bun can report an unknown shell when the OS manager launches the executable without SHELL.
// Resolve the account's actual login shell through the system directory in that case.
let systemShell: string | undefined;
function accountLoginShell(uid: number): string {
  if (systemShell !== undefined) return systemShell;
  try {
    const options: ExecFileSyncOptionsWithStringEncoding = {
      encoding: "utf8",
      timeout: 1_000,
      stdio: ["ignore", "pipe", "ignore"],
    };
    const found =
      process.platform === "darwin"
        ? /^shell:\s+(.+)$/m.exec(
            execFileSync("/usr/bin/dscacheutil", ["-q", "user", "-a", "uid", String(uid)], options),
          )?.[1]
        : process.platform === "linux"
          ? execFileSync("/usr/bin/getent", ["passwd", String(uid)], options)
              .trim()
              .split(":")[6]
          : undefined;
    systemShell = found && isAbsolute(found) ? found : "";
  } catch {
    systemShell = "";
  }
  return systemShell;
}

function account(): {
  readonly shell: string;
  readonly homedir: string;
  readonly username: string;
} {
  try {
    const info = userInfo();
    return {
      shell: info.shell && isAbsolute(info.shell) ? info.shell : accountLoginShell(info.uid),
      homedir: info.homedir,
      username: info.username,
    };
  } catch {
    // Some system accounts have no passwd entry; fall back to environment variables.
    return { shell: "", homedir: "", username: "" };
  }
}

/**
 * The environment a login shell for this computer's user starts from. It does not inherit
 * Host daemon's own environment: a Finder- or Dock-launched app has a bare `PATH`, and the person's
 * login profiles are what put Homebrew and `~/.local/bin` on it (ADR-0057).
 */
export function loginShellEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const user = account();
  const env: Record<string, string> = { PATH: BASE_PATH };
  for (const name of PASSED_VARIABLES) {
    const value = source[name];
    if (value) env[name] = value;
  }
  env["HOME"] ??= user.homedir;
  env["USER"] ??= user.username;
  env["SHELL"] = user.shell || source["SHELL"] || "/bin/sh";
  return env;
}

const DISCOVERY_TIMEOUT_MS = 30_000;

/** This computer's login shell, the same one new terminals start in (`targetLoginArgv`). */
export function createLocalLoginShell(): LoginShellPort {
  return {
    run(command) {
      const [file, ...args] = targetLoginArgv(command);
      return new Promise((resolve) => {
        execFile(
          file ?? "/bin/sh",
          args,
          { env: loginShellEnvironment(), timeout: DISCOVERY_TIMEOUT_MS, maxBuffer: 65_536 },
          (error, stdout) => {
            // A profile may exit non-zero after the probe printed; a timeout or empty output is a failure.
            const killed = error?.killed ?? false;
            resolve(!killed && stdout.length > 0 ? stdout : undefined);
          },
        );
      });
    },
  };
}

/**
 * Static POSIX launcher run inside the login shell. The program and its arguments arrive in
 * environment variables, so no argument is ever parsed by the person's shell (zsh, bash, or fish),
 * and the variables are removed before the agent starts. Standard streams come back from 3, 4, 5.
 */
const LAUNCH_SCRIPT = [
  "p=$SIGO_CLI_EXECUTABLE; n=$SIGO_CLI_ARGC; i=0; set --",
  'while [ "$i" -lt "$n" ]; do eval "set -- \\"\\$@\\" \\"\\${SIGO_CLI_ARG_$i}\\""; unset "SIGO_CLI_ARG_$i"; i=$((i + 1)); done',
  "unset SIGO_CLI_EXECUTABLE SIGO_CLI_ARGC",
  'exec "$p" "$@" <&3 >&4 2>&5 3<&- 4>&- 5>&-',
].join("\n");

const LAUNCH_COMMAND = `exec /bin/sh -c '${LAUNCH_SCRIPT}'`;

/** A coding plan launch for an agent that host runtime discovery did not find on this computer. */
export class CodingPlanNotFound extends Error {
  readonly adapter: CliLaunchRequest["adapter"];

  constructor(adapter: CliLaunchRequest["adapter"]) {
    super(`Coding plan for ${adapter} is not found on this computer.`);
    this.name = "CodingPlanNotFound";
    this.adapter = adapter;
  }
}

/**
 * Start coding plan processes by the absolute path host runtime discovery found, inside the login
 * shell, never by bare command name or with Host daemon's environment (ADR-0057).
 */
export function loginShellCodingPlanLaunch(
  discovery: () => readonly DetectedCliAgent[],
): (request: CliLaunchRequest) => CliLaunch {
  return ({ adapter, args, env }) => {
    const agent = discovery().find(
      (item) => item.brainAdapterKind === adapter && item.status !== "not_found",
    );
    if (!agent?.executablePath) {
      throw new CodingPlanNotFound(adapter);
    }
    const [file, ...shellArgs] = targetLoginArgv(LAUNCH_COMMAND);
    const argEnv = Object.fromEntries(args.map((arg, index) => [`SIGO_CLI_ARG_${index}`, arg]));
    return {
      file: file ?? "/bin/sh",
      args: shellArgs,
      executable: agent.executablePath,
      env: {
        ...loginShellEnvironment(),
        ...env,
        ...argEnv,
        SIGO_CLI_EXECUTABLE: agent.executablePath,
        SIGO_CLI_ARGC: String(args.length),
      },
    };
  };
}

/**
 * This computer's host runtime discovery for the Create menu and the Chat bridge. With the Bot runtime loaded it is
 * Model Access's, so Bot settings read the same result; before that (a Desktop that has not opened Bots yet) the same
 * probe runs in the same login shell, and the Bot runtime probes again when it loads.
 */
export function localHostRuntimes(options: {
  readonly loginShell: LoginShellPort;
  readonly modelAccess: () => ModelAccessService | undefined;
}): LocalHostRuntimes {
  let latest: readonly HostRuntime[] | undefined;
  return {
    async refresh() {
      const modelAccess = options.modelAccess();
      const runtimes = modelAccess
        ? await modelAccess.refreshHostRuntimes()
        : (await probeHostRuntimes({ shell: options.loginShell }))?.runtimes;
      if (runtimes) latest = runtimes;
      return runtimes;
    },
    latest() {
      return options.modelAccess()?.latestHostRuntimes() ?? latest;
    },
    executable(id) {
      const stored = options
        .modelAccess()
        ?.listCliDetections()
        .find((agent) => agent.id === id);
      return stored?.executablePath ?? latest?.find((runtime) => runtime.id === id)?.executablePath;
    },
  };
}
