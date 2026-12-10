// File-based PID lock for serializing local builds and quality gates across processes.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";

function readLockPid(lockFile) {
  try {
    const pid = Number.parseInt(readFileSync(lockFile, "utf8"), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    // Lock file may have been removed or not yet flushed by another process.
    return null;
  }
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "EPERM");
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Acquires an exclusive PID lock at `lockFile`, reclaiming stale locks whose holder exited.
 * @returns {() => void} release callback
 */
export function acquirePidLock(
  lockFile,
  { pollMs = 100, wait = sleep, alive = isProcessAlive, log } = {},
) {
  mkdirSync(dirname(lockFile), { recursive: true });
  let announced = false;
  for (;;) {
    try {
      writeFileSync(lockFile, `${process.pid}\n`, { flag: "wx" });
      return () => {
        if (readLockPid(lockFile) === process.pid) rmSync(lockFile, { force: true });
      };
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) {
        throw error;
      }
    }
    const holder = readLockPid(lockFile);
    if (holder === null || !alive(holder)) {
      rmSync(lockFile, { force: true });
      continue;
    }
    if (!announced && log) log(holder);
    announced = true;
    wait(pollMs);
  }
}
