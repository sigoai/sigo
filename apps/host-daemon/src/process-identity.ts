// oxlint-disable-next-line typescript/triple-slash-reference -- Include the ambient Bun built-in declaration for source consumers.
/// <reference path="./bun-ffi.d.ts" />

import { readFileSync, statSync } from "node:fs";
import { uptime } from "node:os";

export interface ProcessIdentity {
  pid: number;
  parent: number;
  group: number;
  foregroundGroup: number;
  uid: number;
  started: string;
  startedAt: number;
}

export type ProcessReader = (pid: number) => ProcessIdentity | undefined;

function linuxProcess(pid: number): ProcessIdentity | undefined {
  try {
    const path = `/proc/${pid}`;
    const directory = statSync(path);
    const stat = readFileSync(`${path}/stat`, "utf8");
    if (stat.slice(0, stat.indexOf(" ")) !== String(pid)) return;
    // comm is parenthesized and may itself contain closing parentheses.
    const fields = stat
      .slice(stat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/u);
    const parent = Number(fields[1]);
    const group = Number(fields[2]);
    const foregroundGroup = Number(fields[5]);
    const started = fields[19];
    if (
      fields[0] === "Z" ||
      !started ||
      !/^\d+$/u.test(started) ||
      !Number.isInteger(parent) ||
      !Number.isInteger(group) ||
      !Number.isInteger(foregroundGroup) ||
      statSync(path).ino !== directory.ino
    )
      return;
    // procfs reports process start in USER_HZ ticks (100 Hz on Linux arm64 and x64).
    const startedAt = Date.now() - uptime() * 1_000 + Number(started) * 10;
    return { pid, parent, group, foregroundGroup, uid: directory.uid, started, startedAt };
  } catch {
    return;
  }
}

let reader: Promise<ProcessReader | undefined> | undefined;

export function hostProcessReader(): Promise<ProcessReader | undefined> {
  reader ??= loadProcessReader().catch(() => undefined);
  return reader;
}

async function loadProcessReader(): Promise<ProcessReader | undefined> {
  if (process.platform === "linux") return linuxProcess;
  if (process.platform !== "darwin" || !process.versions.bun) return;
  const { dlopen, ptr } = await import("bun:ffi");
  const { symbols } = dlopen("/usr/lib/libproc.dylib", {
    proc_pidinfo: { args: ["i32", "i32", "u64", "ptr", "i32"], returns: "i32" },
  });
  return (pid) => {
    // Darwin sys/proc_info.h: PROC_PIDTBSDINFO (3) returns struct proc_bsdinfo.
    const data = new Uint8Array(136);
    if (symbols.proc_pidinfo(pid, 3, 0, ptr(data), data.byteLength) !== data.byteLength) return;
    const view = new DataView(data.buffer);
    if (view.getUint32(12, true) !== pid || view.getUint32(4, true) === 5) return;
    const started = view.getBigUint64(120, true) * 1_000_000n + view.getBigUint64(128, true);
    if (!started) return;
    return {
      pid,
      parent: view.getUint32(16, true),
      group: view.getUint32(100, true),
      foregroundGroup: view.getInt32(112, true),
      uid: view.getUint32(20, true),
      started: String(started),
      startedAt: Number(started) / 1_000,
    };
  };
}
