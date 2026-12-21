import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { DevUsageError, parseDevArguments } from "./arguments.ts";
import {
  coreListening,
  dailyCoreSocket,
  DEV_CORE_SESSION,
  devHome,
  readIsolatedCoreStatus,
  readServerStatus,
  scrubCoreEnvironment,
  sharedCoreEnvironment,
  startIsolatedCore,
} from "./dev-core.ts";

// Dev entrypoints connect to the daily core by default to inspect real data; `--dev-core` connects to the shared dev core (SIGO-161).
// When running `pnpm dev` from a herdr terminal or daily shell where inherited HC_SOCKET / HC_TERMINAL_SOCKET point to another core,
// neither the daily core path nor the environment passed to the dev core is affected.

const DAILY_SOCKET = "/Users/someone/.local/state/herdr-core/default/default.sock";
const inheritedFromDailyTerminal = {
  HOME: "/Users/someone",
  PATH: "/usr/bin",
  HC_SOCKET: DAILY_SOCKET,
  HC_SESSION: "default",
  HC_TERMINAL_SOCKET: DAILY_SOCKET,
  HC_TERMINAL_ID: "t1k4",
  HC_SCOPE: "scope",
  SIGO_CORE_SOCKETS: JSON.stringify([DAILY_SOCKET]),
  SIGO_STATE_DIR: "/Users/someone/.sigo",
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-dev-core-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("defaults to daily core at herdr-core default session, ignoring inherited HC_SOCKET", () => {
  expect(parseDevArguments([])).toEqual({
    core: { kind: "daily" },
    open: true,
    desktop: false,
    agent: false,
  });
  expect(dailyCoreSocket({ ...inheritedFromDailyTerminal, HC_SOCKET: "/tmp/other.sock" })).toBe(
    DAILY_SOCKET,
  );
  expect(dailyCoreSocket({ HOME: "/Users/someone", XDG_STATE_HOME: "/state" })).toBe(
    "/state/herdr-core/default/default.sock",
  );
  // Relative XDG_STATE_HOME is ignored and falls back to ~/.local/state.
  expect(dailyCoreSocket({ HOME: "/Users/someone", XDG_STATE_HOME: "state" })).toBe(DAILY_SOCKET);
});

test("--dev-core targets shared dev core under dev home instead of inherited daily core", () => {
  expect(parseDevArguments(["--dev-core"]).core).toEqual({ kind: "shared" });
  const home = devHome(inheritedFromDailyTerminal);
  expect(home.socket).toBe(`/Users/someone/.sigo-dev/herdr-core/${DEV_CORE_SESSION}.sock`);
  expect(home.socket).not.toBe(DAILY_SOCKET);
});

test("sharedCoreEnvironment replaces inherited daily core variables", () => {
  const home = devHome({ ...inheritedFromDailyTerminal, SIGO_DEV_HOME: root });
  const env = sharedCoreEnvironment(home, inheritedFromDailyTerminal);
  expect(env["HC_SOCKET"]).toBe(join(root, "herdr-core", `${DEV_CORE_SESSION}.sock`));
  expect(env["HC_SESSION"]).toBe(DEV_CORE_SESSION);
  expect(env["XDG_STATE_HOME"]).toBe(root);
  expect(env["XDG_RUNTIME_DIR"]).toBe(root);
  for (const name of ["HC_TERMINAL_SOCKET", "HC_TERMINAL_ID", "HC_SCOPE", "SIGO_CORE_SOCKETS"])
    expect(env[name]).toBeUndefined();
  expect(Object.values(env)).not.toContain(DAILY_SOCKET);
  // Shells inside the dev core inherit the user's own HOME.
  expect(env["HOME"]).toBe("/Users/someone");
});

test("scrubCoreEnvironment removes inherited daily core variables for isolated core", () => {
  const env = scrubCoreEnvironment(inheritedFromDailyTerminal);
  expect(Object.values(env)).not.toContain(DAILY_SOCKET);
  expect(env["SIGO_STATE_DIR"]).toBeUndefined();
});

test("SIGO_DEV_HOME must be an absolute path", () => {
  expect(() => devHome({ SIGO_DEV_HOME: "relative/dir" })).toThrow(
    "SIGO_DEV_HOME must be an absolute path.",
  );
});

test("--dev-core, --isolated, and --core are mutually exclusive; --core requires an absolute path", () => {
  expect(parseDevArguments(["--isolated", "--no-open"])).toEqual({
    core: { kind: "isolated" },
    open: false,
    desktop: false,
    agent: false,
  });
  expect(parseDevArguments(["--", "--core", "/tmp/a.sock"])).toEqual({
    core: { kind: "explicit", socket: "/tmp/a.sock" },
    open: true,
    desktop: false,
    agent: false,
  });
  expect(parseDevArguments(["--core=/tmp/b.sock"]).core).toEqual({
    kind: "explicit",
    socket: "/tmp/b.sock",
  });
  expect(() => parseDevArguments(["--isolated", "--core", "/tmp/a.sock"])).toThrow(DevUsageError);
  expect(() => parseDevArguments(["--dev-core", "--isolated"])).toThrow(DevUsageError);
  expect(() => parseDevArguments(["--core"])).toThrow(DevUsageError);
  expect(() => parseDevArguments(["--core", "a.sock"])).toThrow(DevUsageError);
  expect(() => parseDevArguments(["--daily"])).toThrow(DevUsageError);
});

test("pnpm dev:desktop arguments enable desktop window without browser and compose with core flags", () => {
  expect(parseDevArguments(["--desktop", "--no-open", "--isolated"])).toEqual({
    core: { kind: "isolated" },
    open: false,
    desktop: true,
    agent: false,
  });
});

test("coreListening probes socket connectivity across missing, closed, and listening states", async () => {
  const socket = join(root, "core.sock");
  expect(await coreListening(socket)).toBe(false);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  expect(await coreListening(socket)).toBe(true);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(await coreListening(socket)).toBe(false);
});

test("readServerStatus validates hc server status --json output and rejects invalid shapes", () => {
  expect(readServerStatus('{"pid":4242,"version":"0.9.1","uptime":12}')).toEqual({
    pid: 4242,
    version: "0.9.1",
  });
  for (const stdout of ['{"pid":"4242","version":"0.9.1"}', '{"pid":4242}', "null", "not json"])
    expect(readServerStatus(stdout)).toBeUndefined();
});

test("readIsolatedCoreStatus parses the recorded core status and ignores missing or invalid files", () => {
  expect(readIsolatedCoreStatus(root)).toBeUndefined();
  writeFileSync(join(root, "core-status.json"), '{"pid":4242,"version":"0.1.23"}');
  expect(readIsolatedCoreStatus(root)).toEqual({ pid: 4242, version: "0.1.23" });
  writeFileSync(join(root, "core-status.json"), "broken");
  expect(readIsolatedCoreStatus(root)).toBeUndefined();
});

function fakeIsolatedCoreScript(logPath: string): string {
  const script = join(root, "fake-isolated-core.sh");
  writeFileSync(
    script,
    `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  up)
    instance=$(mktemp -d /tmp/sigo-accept.XXXXXX)
    mkdir -p "$instance/herdr-core"
    cat > "$instance/env.sh" <<EOF
export HOME="$instance"
export HC_SESSION="fake-session"
export HC_SOCKET="$instance/herdr-core/fake-session.sock"
export SIGO_STATE_DIR="$instance/sigo-state"
EOF
    printf '{"pid":4242,"version":"0.1.23"}\\n' > "$instance/core-status.json"
    printf '%s\\n' "$instance"
    ;;
  down)
    printf 'down %s\\n' "\${2:-}" >> "${logPath}"
    if [ -n "\${2:-}" ] && [ -d "\${2}" ]; then rm -rf "\${2}"; fi
    ;;
  *)
    exit 2
    ;;
esac
`,
  );
  chmodSync(script, 0o700);
  return script;
}

test("startIsolatedCore records status and stop runs down once for its own root", async () => {
  const logPath = join(root, "down.log");
  const script = fakeIsolatedCoreScript(logPath);
  const isolated = await startIsolatedCore(process.pid, script);
  try {
    expect(isolated.root).toMatch(/^\/tmp\/sigo-accept\./);
    expect(isolated.socket).toBe(join(isolated.root, "herdr-core", "fake-session.sock"));
    expect(isolated.status).toEqual({ pid: 4242, version: "0.1.23" });
    expect(existsSync(isolated.root)).toBe(true);

    await isolated.stop();
    expect(existsSync(isolated.root)).toBe(false);
    expect(readFileSync(logPath, "utf8")).toBe(`down ${isolated.root}\n`);

    await isolated.stop();
    expect(readFileSync(logPath, "utf8")).toBe(`down ${isolated.root}\n`);
  } finally {
    await isolated.stop();
  }
});

test("isolated core watchdog reclaims a root after its owner exits", async () => {
  const logPath = join(root, "watchdog-down.log");
  const script = fakeIsolatedCoreScript(logPath);
  const owner = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 600)"], {
    stdio: "ignore",
  });
  const isolated = await startIsolatedCore(owner.pid ?? 0, script);
  try {
    expect(existsSync(isolated.root)).toBe(true);
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (!existsSync(isolated.root) && existsSync(logPath)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(existsSync(isolated.root)).toBe(false);
    expect(readFileSync(logPath, "utf8")).toBe(`down ${isolated.root}\n`);
  } finally {
    owner.kill("SIGKILL");
    await isolated.stop();
  }
});
