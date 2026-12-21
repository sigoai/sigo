import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  ensureProtoGenerated,
  isHostDaemonSource,
  isProtoDefinitionSource,
  parseBinaryVersion,
  readBinaryVersion,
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

test("parseBinaryVersion accepts a single trimmed version line", () => {
  expect(parseBinaryVersion("0.1.25\n")).toBe("0.1.25");
  expect(parseBinaryVersion('{"type":"version","version":"0.1.26"}\n')).toBe("0.1.26");
  expect(parseBinaryVersion('{"type":"version","version":" 0.1.26 ","extra":true}')).toBe("0.1.26");
  expect(parseBinaryVersion("")).toBeUndefined();
  expect(parseBinaryVersion("\n\n")).toBeUndefined();
});

test("parseBinaryVersion validates JSON version payloads with Zod and rejects malformed fields", () => {
  // Invalid JSON with a leading brace falls back to the first line.
  expect(parseBinaryVersion('{"version": 42}')).toBe('{"version": 42}');
  expect(parseBinaryVersion('{"version":"   "}')).toBe('{"version":"   "}');
  expect(parseBinaryVersion('{"type":"version"}')).toBe('{"type":"version"}');
  expect(parseBinaryVersion('{"version":null}')).toBe('{"version":null}');
  expect(parseBinaryVersion('{"type":"version","version":"0.1.27"}')).toBe("0.1.27");
  // Non-JSON multi-line output falls back to its first human-readable line.
  expect(parseBinaryVersion("0.1.27\nsecond\n")).toBe("0.1.27");
});

test("readBinaryVersion runs the daemon binary version command and falls back to unknown", async () => {
  const root = mkdtempSync(join(tmpdir(), "sigo-dev-version-"));
  try {
    const binary = join(root, "fake-sigo");
    writeFileSync(
      binary,
      '#!/bin/sh\nif [ "$1" = "version" ]; then echo "0.1.77"; exit 0; fi\nexit 2\n',
    );
    chmodSync(binary, 0o755);
    expect(await readBinaryVersion(binary, {})).toBe("0.1.77");
    const failing = join(root, "missing-sigo");
    expect(await readBinaryVersion(failing, {})).toBe("unknown");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
