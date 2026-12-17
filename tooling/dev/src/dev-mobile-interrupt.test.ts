import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const FIXTURE = fileURLToPath(new URL("./dev-mobile-interrupt.fixture.ts", import.meta.url));
const LOCK_SCRIPT = fileURLToPath(new URL("../../accept/device-lock.sh", import.meta.url));

describe("dev:mobile real-process interruption", () => {
  it("closes the owned session and releases the per-device lock on SIGINT during build", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-dev-mobile-interrupt-"));
    const repo = join(root, "repo");
    const stateDir = join(root, "state");
    const logPath = join(root, "calls.log");
    const childPidPath = join(root, "child.pid");
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });

    const child = spawn(
      process.execPath,
      [FIXTURE, repo, stateDir, LOCK_SCRIPT, logPath, childPidPath],
      { cwd: repo, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fixture did not become ready")), 10_000);
      const onData = () => {
        if (stdout.includes("READY")) {
          clearTimeout(timer);
          child.stdout.off("data", onData);
          resolve();
        }
      };
      child.stdout.on("data", onData);
    });

    const lockPath = join(repo, ".git", "device-locks", "device-SIM-INTERRUPT.lock");
    expect(existsSync(lockPath)).toBe(true);
    const buildChildPid = Number(readFileSync(childPidPath, "utf8").trim());
    expect(buildChildPid).toBeGreaterThan(0);

    child.kill("SIGINT");
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => child.once("exit", (code, signal) => resolve({ code, signal })),
    );

    expect(exit.signal === "SIGINT" || exit.code === 130).toBe(true);
    expect(stderr).not.toContain("uncaught");
    expect(existsSync(lockPath)).toBe(false);
    const calls = readFileSync(logPath, "utf8");
    expect(calls).toContain("open --platform ios --udid SIM-INTERRUPT");
    expect(calls).toContain("close --session");
    expect(() => process.kill(buildChildPid, 0)).toThrow(/ESRCH|kill/i);
    rmSync(root, { recursive: true, force: true });
  }, 20_000);
});
