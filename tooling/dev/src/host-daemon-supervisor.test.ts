import { join } from "node:path";

import { expect, test } from "vitest";

import {
  ensureProtoGenerated,
  isHostDaemonSource,
  isProtoDefinitionSource,
  resolveRustBinary,
} from "./host-daemon-supervisor.ts";

const expectedBinaryName = process.platform === "win32" ? "sigo.exe" : "sigo";

test("resolveRustBinary runs cargo build on startup even when target/debug/sigo already exists", () => {
  const calls: { command: string; args: readonly string[]; cwd: unknown }[] = [];
  const binary = resolveRustBinary("/repo", {
    env: {},
    checkExists: () => true,
    runCommand: ((command: string, args?: readonly string[], options?: { cwd?: unknown }) => {
      calls.push({ command, args: args ?? [], cwd: options?.cwd });
      return Buffer.alloc(0);
    }) as typeof import("node:child_process").execFileSync,
  });

  expect(binary).toBe(join("/repo", "target", "debug", expectedBinaryName));
  expect(calls).toEqual([
    {
      command: "cargo",
      args: ["build", "--quiet", "-p", "sigo"],
      cwd: "/repo",
    },
  ]);
});

test("resolveRustBinary reuses an existing SIGO_HOST_DAEMON_BIN on initial startup and rebuilds on source change", () => {
  const calls: string[] = [];
  const runCommand = ((command: string) => {
    calls.push(command);
    return Buffer.alloc(0);
  }) as typeof import("node:child_process").execFileSync;

  expect(
    resolveRustBinary("/repo", {
      env: { SIGO_HOST_DAEMON_BIN: "/prebuilt/sigo" },
      checkExists: (path) => path === "/prebuilt/sigo",
      runCommand,
    }),
  ).toBe("/prebuilt/sigo");
  expect(calls).toEqual([]);

  expect(
    resolveRustBinary("/repo", {
      env: { SIGO_HOST_DAEMON_BIN: "/prebuilt/sigo" },
      rebuild: true,
      checkExists: () => true,
      runCommand,
    }),
  ).toBe(join("/repo", "target", "debug", expectedBinaryName));
  expect(calls).toEqual(["cargo"]);
});

test("resolveRustBinary fails fast when SIGO_HOST_DAEMON_BIN points to a missing file", () => {
  expect(() =>
    resolveRustBinary("/repo", {
      env: { SIGO_HOST_DAEMON_BIN: "/missing/sigo" },
      checkExists: () => false,
    }),
  ).toThrow("SIGO_HOST_DAEMON_BIN does not exist: /missing/sigo");
});

test("source classifiers recognize Rust, Cargo, and Protobuf inputs", () => {
  expect(isHostDaemonSource("src/daemon.rs")).toBe(true);
  expect(isHostDaemonSource("build.rs")).toBe(true);
  expect(isHostDaemonSource("Cargo.toml")).toBe(true);
  expect(isHostDaemonSource("sigo/terminals/v1/terminals.proto")).toBe(true);
  expect(isHostDaemonSource("sigo/rpc/v1/domain_codes.json")).toBe(true);
  expect(isHostDaemonSource("README.md")).toBe(false);

  expect(isProtoDefinitionSource("sigo/terminals/v1/terminals.proto")).toBe(true);
  expect(isProtoDefinitionSource("sigo/rpc/v1/domain_codes.json")).toBe(true);
  expect(isProtoDefinitionSource("src/daemon.rs")).toBe(false);
});

test("ensureProtoGenerated runs the turbo proto generation task", () => {
  const calls: { command: string; args: readonly string[]; cwd: unknown }[] = [];
  ensureProtoGenerated("/repo", ((
    command: string,
    args?: readonly string[],
    options?: { cwd?: unknown },
  ) => {
    calls.push({ command, args: args ?? [], cwd: options?.cwd });
    return Buffer.alloc(0);
  }) as typeof import("node:child_process").execFileSync);

  expect(calls).toEqual([
    {
      command: "pnpm",
      args: ["exec", "turbo", "run", "//#proto:gen", "--output-logs=errors-only"],
      cwd: "/repo",
    },
  ]);
});
