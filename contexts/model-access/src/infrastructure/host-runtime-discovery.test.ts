import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { discoverHostRuntimes, type LoginShellPort } from "./host-runtime-discovery.ts";

const execFileAsync = promisify(execFile);

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-runtime-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Fake coding agent: prints a version, and its login status check exits with `statusExit`. */
function writeAgent(directory: string, name: string, version: string, statusExit: number): void {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      `if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi`,
      `if [ "$1" = "auth" ] || [ "$1" = "login" ]; then exit ${statusExit}; fi`,
      "exit 2",
      "",
    ].join("\n"),
  );
  chmodSync(path, 0o755);
}

/**
 * Real `/bin/sh` standing in for the login shell: the script runs with `PATH` set as a login
 * profile would set it, and file descriptor 4 carries the probe output.
 */
function shellWithPath(path: string): LoginShellPort {
  return {
    async run(script) {
      const { stdout } = await execFileAsync("/bin/sh", ["-c", `exec 4>&1; ${script}`], {
        env: { PATH: path, HOME: root },
        timeout: 10_000,
      });
      return stdout;
    },
  };
}

describe("discoverHostRuntimes", () => {
  test("reports absolute path, version, and login status for each coding agent", async () => {
    const bin = join(root, "agents", "bin");
    writeAgent(bin, "claude", "2.1.0 (Claude Code)", 0);
    writeAgent(bin, "codex", "codex-cli 0.175.0", 1);

    const discovery = await discoverHostRuntimes({
      shell: shellWithPath(`${bin}:/usr/bin:/bin`),
      now: () => 7_000,
    });

    const byId = new Map(discovery?.map((agent) => [agent.id, agent]));
    expect(byId.get("claude-code")).toMatchObject({
      status: "ready",
      detected: true,
      executablePath: join(bin, "claude"),
      version: "2.1.0 (Claude Code)",
      updatedAt: 7_000,
    });
    expect(byId.get("codex")).toMatchObject({
      status: "sign_in_required",
      detected: true,
      executablePath: join(bin, "codex"),
      version: "codex-cli 0.175.0",
    });
    expect(byId.get("antigravity")).toMatchObject({ status: "not_found", detected: false });
    expect(byId.get("antigravity")?.executablePath).toBeUndefined();
  });

  test("finds Antigravity under its agy command name", async () => {
    const bin = join(root, "local", "bin");
    writeAgent(bin, "agy", "1.5.28", 0);

    const discovery = await discoverHostRuntimes({ shell: shellWithPath(`${bin}:/usr/bin:/bin`) });

    expect(discovery?.find((agent) => agent.id === "antigravity")).toMatchObject({
      status: "ready",
      binary: "agy",
      executablePath: join(bin, "agy"),
      brainAdapterKind: "antigravity-acp",
    });
  });

  test("returns undefined when the login shell fails, so a stored result is kept", async () => {
    const discovery = await discoverHostRuntimes({
      shell: {
        async run() {
          return undefined;
        },
      },
    });
    expect(discovery).toBeUndefined();
  });

  test("ignores malformed probe lines and relative paths", async () => {
    const discovery = await discoverHostRuntimes({
      shell: {
        async run() {
          return [
            "profile noise",
            "sigo-host-runtime:codex\tcodex\tready\tcodex-cli 1.0",
            "sigo-host-runtime:claude-code\t/opt/bin/claude\tready\t",
            "sigo-host-runtime:antigravity\t\tnot_found\t",
          ].join("\n");
        },
      },
    });
    const byId = new Map(discovery?.map((agent) => [agent.id, agent]));
    expect(byId.get("codex")?.status).toBe("not_found");
    expect(byId.get("claude-code")).toMatchObject({
      status: "ready",
      executablePath: "/opt/bin/claude",
    });
    expect(byId.get("claude-code")?.version).toBeUndefined();
  });
});
