import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";

import { repositoryRoot } from "./workspace-sources.ts";

// Runs the real dev CLI and isolated-core launcher against a stub hc + a Host daemon that fails
// startup, proving partial-start cleanup removes only the new instance's resources.

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const hooks = fileURLToPath(new URL("./source-hooks.ts", import.meta.url));

let work: string;
let bin: string;
let hcLog: string;
let hcPidLog: string;
let acceptTag: string;
let acceptPrefix: string;
let rootsBefore: Set<string>;
let stateDirsBefore: Set<string>;

function listAcceptRoots(): Set<string> {
  const parent = "/tmp";
  const entries = existsSync(parent) ? spawnSync("ls", [parent], { encoding: "utf8" }) : undefined;
  return new Set(
    (entries?.stdout ?? "")
      .split("\n")
      .filter((name) => name.startsWith(`${acceptTag}.`))
      .map((name) => join(parent, name)),
  );
}

function listStateDirs(): Set<string> {
  const parent = join(repositoryRoot, ".scratch", "dev", "instances");
  const entries = existsSync(parent) ? spawnSync("ls", [parent], { encoding: "utf8" }) : undefined;
  return new Set(
    (entries?.stdout ?? "")
      .split("\n")
      .filter(Boolean)
      .map((name) => join(parent, name)),
  );
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function waitForGone(pid: number, timeoutMs = 5_000): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return !processAlive(pid);
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "sigo-dev-cli-"));
  acceptTag = `sigo-cli-${process.pid}`;
  acceptPrefix = `/tmp/${acceptTag}.`;
  bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  hcLog = join(work, "hc.log");
  hcPidLog = join(work, "hc-pids.log");
  writeFileSync(hcLog, "");
  writeFileSync(hcPidLog, "");

  const fakePnpm = join(bin, "pnpm");
  writeFileSync(fakePnpm, "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(fakePnpm, 0o755);

  const fakeHc = join(bin, "hc");
  writeFileSync(
    fakeHc,
    `#!/usr/bin/env bash
set -euo pipefail
cmd="\${1:-}"; shift || true
case "$cmd" in
  --version) echo "hc 0.1.23" ;;
  server)
    sub="\${1:-}"; shift || true
    case "$sub" in
      start)
        case "\${HC_SOCKET:-}" in "$HOME"/*) ;; *)
          printf 'violation start %s\\n' "\${HC_SOCKET:-}" >> "${hcLog}"
          exit 4
        ;; esac
        dir="$HOME/fake-hc"; mkdir -p "$dir"
        (
          trap 'exit 0' TERM
          while :; do sleep 1; done
        ) </dev/null >/dev/null 2>&1 &
        printf '%s\\n' "$!" > "$dir/core.pid"
        printf '%s\\n' "$!" >> "${hcPidLog}"
        mkdir -p "$(dirname "$HC_SOCKET")"
        : > "$HC_SOCKET"
        ;;
      status)
        pid="$(cat "$HOME/fake-hc/core.pid")"
        printf '{"pid":%s,"version":"0.1.23"}\\n' "$pid"
        ;;
      stop)
        case "\${HC_SOCKET:-}" in "$HOME"/*) ;; *)
          printf 'violation stop %s\\n' "\${HC_SOCKET:-}" >> "${hcLog}"
          exit 4
        ;; esac
        if [ -f "$HOME/fake-hc/core.pid" ]; then
          pid="$(cat "$HOME/fake-hc/core.pid")"
          kill -TERM "$pid" 2>/dev/null || true
          for _ in $(seq 1 100); do kill -0 "$pid" 2>/dev/null || break; sleep 0.02; done
        fi
        rm -f "\${HC_SOCKET:-}"
        ;;
      *) exit 2 ;;
    esac
    ;;
  run) printf '{"address":"t1"}\\n' ;;
  *) exit 2 ;;
esac
`,
  );
  chmodSync(fakeHc, 0o755);

  const failingDaemon = join(work, "failing-sigo");
  writeFileSync(
    failingDaemon,
    `#!/usr/bin/env bash
if [ "\${1:-}" = "version" ]; then echo "1.2.3"; exit 0; fi
printf '{"type":"error","error":{"message":"simulated host daemon failure"}}\\n'
exit 1
`,
  );
  chmodSync(failingDaemon, 0o755);
  process.env["SIGO_HOST_DAEMON_BIN"] = failingDaemon;

  rootsBefore = listAcceptRoots();
  stateDirsBefore = listStateDirs();
});

afterEach(() => {
  delete process.env["SIGO_HOST_DAEMON_BIN"];
  for (const root of listAcceptRoots())
    if (!rootsBefore.has(root)) rmSync(root, { recursive: true, force: true });
  for (const dir of listStateDirs())
    if (!stateDirsBefore.has(dir)) rmSync(dir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
  rootsBefore = new Set();
  stateDirsBefore = new Set();
});

test(
  "dev CLI partial start failure stops only its isolated core and removes its state",
  { timeout: 60_000 },
  () => {
    const sentinel = spawn("sleep", ["30"], { stdio: "ignore" });
    const sentinelPid = sentinel.pid ?? 0;
    try {
      const result = spawnSync(
        process.execPath,
        ["--import", hooks, cli, "--isolated", "--no-open"],
        {
          cwd: repositoryRoot,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env["PATH"] ?? ""}`,
            SIGO_DEV_HOME: join(work, "dev-home"),
            SIGO_ACCEPT_ROOT_PREFIX: acceptPrefix,
            HC_SOCKET: "/tmp/outer-daily-core.sock",
            HC_SESSION: "outer-daily",
            SIGO_STATE_DIR: "/tmp/outer-daily-state",
            FAKE_HC_LOG: hcLog,
          },
          encoding: "utf8",
          timeout: 45_000,
        },
      );
      expect(result.status).not.toBe(0);
      expect(`${result.stderr}\n${result.stdout}`).toContain("simulated host daemon failure");

      // The isolated core root and owner state directory created by this CLI are gone.
      const newRoots = [...listAcceptRoots()].filter((root) => !rootsBefore.has(root));
      expect(newRoots).toEqual([]);
      const newStateDirs = [...listStateDirs()].filter((dir) => !stateDirsBefore.has(dir));
      expect(newStateDirs).toEqual([]);

      const pids = readFileSync(hcPidLog, "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
      expect(pids).toHaveLength(1);
      expect(waitForGone(pids[0] ?? 0)).toBe(true);
      // Inherited daily core selection never reached hc, and an unrelated session stays alive.
      expect(readFileSync(hcLog, "utf8")).toBe("");
      expect(processAlive(sentinelPid)).toBe(true);
    } finally {
      if (sentinelPid) process.kill(sentinelPid, "SIGKILL");
    }
  },
);

test("an unknown --reset-state namespace lists the choices and exits non-zero before anything starts", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", hooks, cli, "--reset-state", "bot", "--no-open"],
    { cwd: repositoryRoot, encoding: "utf8", timeout: 45_000 },
  );
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Unknown state namespace: bot.");
  expect(result.stderr).toContain(
    "Choose one of: access, bots, chat-apps, connectors, environment,",
  );
  expect(result.stdout).toBe("");
});
