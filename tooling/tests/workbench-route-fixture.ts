import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";

const hc = process.env.SIGO_TEST_HC;

const PROBE = String.raw`
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in sys.stdin:
    command = line.strip()
    if command == 'b': report('state=blocked:kind=question')
    elif command == 'w': report('state=working')
    elif command == 'q': sys.exit(0)
`;

export function isolatedCore(root: string, socket: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  writeFileSync(join(root, "probe.py"), PROBE);
  function run(name: string, ...command: string[]) {
    const { address } = JSON.parse(
      core("run", "--bg", "--no-parent", "--no-notify", "--name", name, ...command),
    ) as { address: string };
    return address;
  }
  return {
    start() {
      core("server", "start");
      return {
        ask: run("route-ask", "python3", "-u", join(root, "probe.py")),
        shell: run("route-shell", "/bin/sleep", "300"),
      };
    },
    /** Terminal started after the page has read the catalog: probe (can report state) or a command that exits immediately. */
    late(name: string) {
      return run(name, "python3", "-u", join(root, "probe.py"));
    },
    exited(name: string) {
      return run(name, "/bin/sh", "-c", "exit 3");
    },
    report(address: string, command: string) {
      core("keys", address, command, "enter");
    },
    /** PTY size core holds for a terminal, as `[cols, rows]`. */
    grid(address: string): [number, number] {
      const { cols, rows } = JSON.parse(core("get", address, "--json")) as {
        cols: number;
        rows: number;
      };
      return [cols, rows];
    },
    stop() {
      core("server", "stop");
    },
  };
}

export function tab(id: string, name: string, ...terminals: string[]) {
  return {
    id: `tb-${id}`,
    name,
    root: {
      type: "row",
      id: `tb-${id}`,
      children: terminals.map((terminal, index) => ({
        id: `p-${id}-${index}`,
        type: "block",
        content: { terminal },
      })),
    },
  };
}

export function space(id: string, name: string, terminal: string) {
  return { id, name, folder: "", tabs: [tab(id, "Main", terminal)] };
}

export async function writeSpaces(socketPath: string, spaces: object[]) {
  const read = await layoutRpc(socketPath, "doc.get");
  const version = (read.result as { version: number }).version;
  const reply = await layoutRpc(socketPath, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}
