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
import { join, resolve } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const ISOLATED_CORE = join(REPO_ROOT, "tooling/accept/isolated-core.sh");

let work;
let bin;
let hcLog;
let hcPidLog;
let env;
const roots = [];

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function waitForLines(path, count, timeoutMs = 5_000) {
  const complete = () => existsSync(path) && readFileSync(path, "utf8").split("\n").length > count;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (complete()) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return complete();
}

function waitForGone(pid, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return !processAlive(pid);
}

function installFakeHc() {
  const fakeHc = join(bin, "hc");
  writeFileSync(
    fakeHc,
    `#!/usr/bin/env bash
set -euo pipefail
cmd="\${1:-}"; shift || true
case "$cmd" in
  --version)
    printf 'hc 0.1.23\\n'
    ;;
  server)
    sub="\${1:-}"; shift || true
    case "$sub" in
      start)
        case "\${HC_SOCKET:-}" in "$HOME"/*) ;; *)
          printf 'violation start %s\\n' "\${HC_SOCKET:-}" >> "${hcLog}"
          exit 4
        ;; esac
        if [ "\${FAKE_HC_FAIL_START:-0}" = "1" ]; then
          echo "fake core start failed" >&2
          exit 3
        fi
        dir="$HOME/fake-hc"
        mkdir -p "$dir"
        if [ -f "$dir/core.pid" ] && kill -0 "$(cat "$dir/core.pid")" 2>/dev/null; then
          exit 0
        fi
        (
          trap 'exit 0' TERM
          while :; do sleep 1; done
        ) </dev/null >/dev/null 2>&1 &
        core_pid=$!
        printf '%s\\n' "$core_pid" > "$dir/core.pid"
        printf '%s\\n' "$core_pid" >> "${hcPidLog}"
        mkdir -p "$(dirname "$HC_SOCKET")"
        : > "$HC_SOCKET"
        ;;
      status)
        dir="$HOME/fake-hc"
        [ -f "$dir/core.pid" ] || { echo "core not running" >&2; exit 1; }
        pid="$(cat "$dir/core.pid")"
        kill -0 "$pid" 2>/dev/null || { echo "core not running" >&2; exit 1; }
        printf '{"pid":%s,"version":"0.1.23","instance":"%s"}\\n' "$pid" "\${HC_SESSION:-}"
        ;;
      stop)
        case "\${HC_SOCKET:-}" in "$HOME"/*) ;; *)
          printf 'violation stop %s\\n' "\${HC_SOCKET:-}" >> "${hcLog}"
          exit 4
        ;; esac
        dir="$HOME/fake-hc"
        if [ -f "$dir/core.pid" ]; then
          pid="$(cat "$dir/core.pid")"
          if kill -0 "$pid" 2>/dev/null; then
            kill -TERM "$pid" 2>/dev/null || true
            for _ in $(seq 1 100); do
              kill -0 "$pid" 2>/dev/null || break
              sleep 0.02
            done
          fi
          rm -f "$dir/core.pid"
        fi
        rm -f "\${HC_SOCKET:-}"
        ;;
      *)
        exit 2
        ;;
    esac
    ;;
  run)
    printf 'run socket=%s\\n' "\${HC_SOCKET:-}" >> "${hcLog}"
    if [ "\${FAKE_HC_FAIL_RUN:-0}" = "1" ]; then
      echo "fake probe failed" >&2
      exit 5
    fi
    printf '{"address":"t1"}\\n'
    ;;
  *)
    exit 2
    ;;
esac
`,
  );
  chmodSync(fakeHc, 0o755);
}

function installFakeNode() {
  const fakeNode = join(bin, "node");
  writeFileSync(
    fakeNode,
    `#!/usr/bin/env bash
set -euo pipefail
sleep 300 &
printf '%s\\n%s\\n' "$$" "$!" > "${join(work, "node-pids.tmp")}"
mv "${join(work, "node-pids.tmp")}" "${join(work, "node-pids.log")}"
wait
`,
  );
  chmodSync(fakeNode, 0o755);
}

function runScript(args, extraEnv = {}) {
  return spawnSync("bash", [ISOLATED_CORE, ...args], {
    cwd: REPO_ROOT,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    timeout: 20_000,
  });
}

function up(extraEnv = {}) {
  const result = runScript(["up"], extraEnv);
  if (result.status !== 0) {
    throw new Error(`up failed (${result.status}): ${result.stderr}\n${result.stdout}`);
  }
  const root = result.stdout.trim();
  roots.push(root);
  return { root, stderr: result.stderr };
}

function metadata(root) {
  return JSON.parse(readFileSync(join(root, "instance.json"), "utf8"));
}

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "sigo-accept-test-"));
  bin = join(work, "bin");
  hcLog = join(work, "hc.log");
  hcPidLog = join(work, "hc-pids.log");
  writeFileSync(hcLog, "");
  writeFileSync(hcPidLog, "");
  mkdirSync(bin, { recursive: true });
  installFakeHc();
  installFakeNode();
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    HOME: join(work, "outer-home"),
    HC_SOCKET: "/tmp/outer-daily-core.sock",
    FAKE_HC_LOG: hcLog,
  };
  delete env.HC_SESSION;
  delete env.XDG_STATE_HOME;
  delete env.SIGO_STATE_DIR;
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    if (existsSync(join(root, "env.sh"))) runScript(["down", root]);
    rmSync(root, { recursive: true, force: true });
  }
  rmSync(work, { recursive: true, force: true });
});

test(
  "concurrent isolated instances own distinct roots, state directories, sockets, and core PIDs",
  { timeout: 30_000 },
  () => {
    const first = up();
    const second = up();
    expect(first.root).not.toBe(second.root);

    const firstMeta = metadata(first.root);
    const secondMeta = metadata(second.root);
    expect(firstMeta.kind).toBe("acceptance");
    expect(firstMeta.schemaVersion).toBe(1);
    expect(firstMeta.instanceId).not.toBe(secondMeta.instanceId);
    expect(firstMeta.session).not.toBe(secondMeta.session);
    expect(firstMeta.stateDirectory).toBe(join(first.root, "sigo-state"));
    expect(secondMeta.stateDirectory).toBe(join(second.root, "sigo-state"));
    expect(firstMeta.stateDirectory).not.toBe(secondMeta.stateDirectory);
    expect(firstMeta.core.socket).toBe(join(first.root, "herdr-core", `${firstMeta.session}.sock`));
    expect(firstMeta.core.socket).not.toBe(secondMeta.core.socket);
    expect(firstMeta.core.pid).not.toBe(secondMeta.core.pid);
    expect(firstMeta.core.version).toBe("0.1.23");
    expect(processAlive(firstMeta.core.pid)).toBe(true);
    expect(processAlive(secondMeta.core.pid)).toBe(true);

    for (const [root, meta] of [
      [first.root, firstMeta],
      [second.root, secondMeta],
    ]) {
      const status = runScript(["status", root]);
      expect(status.status).toBe(0);
      expect(status.stdout).toContain(`instance ${meta.instanceId}`);
      expect(status.stdout).toContain(`root ${root}`);
      expect(status.stdout).toContain(`state dir ${meta.stateDirectory}`);
      expect(status.stdout).toContain(
        `core isolated pid ${meta.core.pid} version 0.1.23 status running socket ${meta.core.socket}`,
      );
    }
  },
);

test(
  "down reclaims only the stopped root's processes and temporary resources",
  { timeout: 30_000 },
  () => {
    const sentinel = spawn("sleep", ["30"], { stdio: "ignore" });
    const sentinelPid = sentinel.pid;
    try {
      const first = up();
      const second = up();
      const firstMeta = metadata(first.root);
      const secondMeta = metadata(second.root);

      const down = runScript(["down", first.root]);
      expect(down.status, `${down.stderr}\n${down.stdout}`).toBe(0);
      expect(existsSync(first.root)).toBe(false);
      expect(waitForGone(firstMeta.core.pid)).toBe(true);

      expect(existsSync(second.root)).toBe(true);
      expect(processAlive(secondMeta.core.pid)).toBe(true);
      expect(existsSync(secondMeta.core.socket)).toBe(true);
      expect(processAlive(sentinelPid)).toBe(true);
      const status = runScript(["status", second.root]);
      expect(status.status).toBe(0);
      expect(status.stdout).toContain(
        `core isolated pid ${secondMeta.core.pid} version 0.1.23 status running`,
      );
      expect(readFileSync(hcLog, "utf8")).not.toContain("violation");

      roots.splice(roots.indexOf(first.root), 1);
    } finally {
      if (sentinelPid) process.kill(sentinelPid, "SIGKILL");
    }
  },
);

test(
  "desktop cleanup terminates its own process group and leaves unrelated processes alive",
  { timeout: 30_000 },
  () => {
    const { root } = up();
    const decoy = spawn("sleep", ["30"], { stdio: "ignore" });
    const decoyPid = decoy.pid;
    try {
      const desktop = runScript(["desktop", root]);
      expect(desktop.status).toBe(0);
      const desktopMeta = metadata(root);
      expect(desktopMeta.desktop?.pid).toBeGreaterThan(0);
      const nodePidLog = join(work, "node-pids.log");
      expect(waitForLines(nodePidLog, 2)).toBe(true);
      const nodePids = readFileSync(nodePidLog, "utf8").trim().split(/\s+/).map(Number);
      expect(nodePids).toHaveLength(2);
      expect(nodePids[0]).toBe(desktopMeta.desktop.pid);
      const latestStatus = runScript(["status", root]);
      expect(latestStatus.stdout).toContain(
        `desktop pid ${desktopMeta.desktop.pid} status running`,
      );

      const down = runScript(["down", root]);
      expect(down.status).toBe(0);
      expect(existsSync(root)).toBe(false);
      expect(waitForGone(desktopMeta.desktop.pid)).toBe(true);
      expect(waitForGone(nodePids[1])).toBe(true);
      expect(processAlive(decoyPid)).toBe(true);
      roots.splice(roots.indexOf(root), 1);
    } finally {
      if (decoyPid) process.kill(decoyPid, "SIGKILL");
    }
  },
);

test("partial up failure cleans up only its started core and root", { timeout: 30_000 }, () => {
  const sentinel = spawn("sleep", ["30"], { stdio: "ignore" });
  const sentinelPid = sentinel.pid;
  try {
    const result = runScript(["up"], { FAKE_HC_FAIL_RUN: "1" });
    expect(result.status).not.toBe(0);
    expect(result.stdout.trim()).toBe("");
    const match = /Cleaned up incomplete isolated core (\/tmp\/sigo-accept\.[A-Za-z0-9]+)/.exec(
      result.stderr,
    );
    expect(match?.[1]).toBeTruthy();
    expect(existsSync(match[1])).toBe(false);
    const pids = readFileSync(hcPidLog, "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
    expect(pids).toHaveLength(1);
    expect(waitForGone(pids[0])).toBe(true);
    expect(processAlive(sentinelPid)).toBe(true);
    expect(readFileSync(hcLog, "utf8")).not.toContain("violation");
  } finally {
    if (sentinelPid) process.kill(sentinelPid, "SIGKILL");
  }
});
