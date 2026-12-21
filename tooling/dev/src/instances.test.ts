import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";

import { devHome, type DevHome } from "./dev-core.ts";
import {
  listInstances,
  registerInstance,
  renderInstanceDiagnostics,
  updateInstance,
  type DevInstance,
} from "./instances.ts";

let root: string;
let home: DevHome;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-dev-instances-"));
  home = devHome({ SIGO_DEV_HOME: root });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function instance(pid: number, name: string, startedAt: number): DevInstance {
  return {
    schemaVersion: 1,
    pid,
    instanceId: `${name}-${pid}`,
    name,
    branch: `feat/${name}`,
    worktree: `/repo/.worktrees/${name}`,
    page: "http://127.0.0.1:5173/",
    companionPort: 0,
    stateDirectory: `/repo/.scratch/dev/instances/${name}-abc`,
    core: {
      kind: "isolated",
      socket: `/tmp/sigo-accept.${name}/herdr-core/core.sock`,
      status: { pid: 500, version: "0.1.23" },
    },
    daemon: {
      socket: `/repo/.scratch/dev/instances/${name}-abc/daemon.sock`,
      pid: 600,
      version: "0.1.25",
    },
    desktop: { pid: 700 },
    startedAt,
  };
}

test("lists registered instances by start time and omits unregistered ones", () => {
  const later = registerInstance(home, instance(process.pid, "b", 2));
  // Use the parent process pid as a second live instance.
  registerInstance(home, instance(process.ppid, "a", 1));
  expect(listInstances(home).map(({ name }) => name)).toEqual(["a", "b"]);
  later();
  expect(listInstances(home).map(({ name }) => name)).toEqual(["a"]);
});

test("updates a live registration with the current daemon PID and version", () => {
  registerInstance(home, instance(process.pid, "a", 1));
  updateInstance(home, {
    ...instance(process.pid, "a", 1),
    daemon: { socket: "/repo/state/daemon.sock", pid: 601, version: "0.1.26" },
  });
  const [stored] = listInstances(home);
  expect(stored?.daemon).toEqual({
    socket: "/repo/state/daemon.sock",
    pid: 601,
    version: "0.1.26",
  });
  const raw = JSON.parse(readFileSync(join(home.instances, `${process.pid}.json`), "utf8"));
  expect(raw.instanceId).toBe(`a-${process.pid}`);
  expect(raw.stateDirectory).toContain("/.scratch/dev/instances/");
});

test("prunes registrations for dead processes or corrupt files when listing", () => {
  registerInstance(home, instance(2 ** 22 + 12_345, "gone", 1));
  mkdirSync(home.instances, { recursive: true });
  const broken = join(home.instances, "999.json");
  writeFileSync(broken, "{");
  expect(listInstances(home)).toEqual([]);
  expect(existsSync(broken)).toBe(false);
});

test("returns an empty list when no instances are registered", () => {
  expect(listInstances(home)).toEqual([]);
});

test("diagnostics identify the instance owner, state directory, and serving processes", () => {
  const first = instance(123, "same", 1);
  const { desktop: _desktop, ...secondBase } = instance(456, "same", 2);
  const second: DevInstance = {
    ...secondBase,
    core: { kind: "shared", socket: home.socket, status: { pid: 501, version: "0.1.24" } },
    daemon: { socket: "/tmp/daemon-b.sock", pid: 601, version: "0.1.26" },
  };
  const diagnostics = [first, second].map(renderInstanceDiagnostics).join("\n");

  expect(diagnostics).toContain("instance same-123");
  expect(diagnostics).toContain("instance same-456");
  expect(diagnostics).toContain("owner pid 123");
  expect(diagnostics).toContain("state dir /repo/.scratch/dev/instances/same-abc");
  expect(diagnostics).toContain("core isolated pid 500 version 0.1.23");
  expect(diagnostics).toContain("core shared pid 501 version 0.1.24");
  expect(diagnostics).toContain(
    "host daemon pid 600 version 0.1.25 socket /repo/.scratch/dev/instances/same-abc/daemon.sock",
  );
  expect(diagnostics).toContain("host daemon pid 601 version 0.1.26 socket /tmp/daemon-b.sock");
  expect(diagnostics).toContain("desktop pid 700");
});

test("pnpm dev:core status reports the serving processes and ownership for each instance", () => {
  const secondPid = process.ppid;
  registerInstance(home, instance(process.pid, "alpha", 1));
  registerInstance(home, {
    ...instance(secondPid, "beta", 2),
    instanceId: `beta-${secondPid}`,
    stateDirectory: "/repo/.scratch/dev/instances/beta-def",
    core: { kind: "shared", socket: home.socket, status: { pid: 502, version: "0.1.24" } },
    daemon: { socket: "/repo/beta-daemon.sock", pid: 602, version: "0.1.26" },
  });
  const hooks = fileURLToPath(new URL("./source-hooks.ts", import.meta.url));
  const cli = fileURLToPath(new URL("./core-cli.ts", import.meta.url));
  const result = spawnSync(process.execPath, ["--import", hooks, cli, "status"], {
    env: { ...process.env, SIGO_DEV_HOME: root },
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  const output = `${result.stdout}\n${result.stderr}`;
  expect(output).toContain(`instance alpha-${process.pid}`);
  expect(output).toContain(`instance beta-${secondPid}`);
  expect(output).toContain(`owner pid ${process.pid}`);
  expect(output).toContain("state dir /repo/.scratch/dev/instances/alpha-abc");
  expect(output).toContain("core isolated pid 500 version 0.1.23");
  expect(output).toContain("core shared pid 502 version 0.1.24");
  expect(output).toContain(
    "host daemon pid 600 version 0.1.25 socket /repo/.scratch/dev/instances/alpha-abc/daemon.sock",
  );
  expect(output).toContain("host daemon pid 602 version 0.1.26 socket /repo/beta-daemon.sock");
  expect(output).toContain("desktop pid 700");
});
