import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DAEMON_SOCKET_FILE,
  DEFAULT_RUST_STATE_DIR_NAME,
  MAX_DIRECT_SOCKET_PATH_BYTES,
  UnixSocketSecurityError,
  defaultProtoStateDirectory,
  fallbackSocketDir,
  inspectNativeDaemonSocket,
  resolveDaemonSocketEndpoint,
} from "../src/unix-socket-path.ts";

describe("unix-socket-path", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  function makePrivateTempDir(prefix: string): string {
    const dir = mkdtempSync(join("/tmp", `${prefix}-`));
    chmodSync(dir, 0o700);
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  async function bindUnixSocket(socketPath: string, mode = 0o600): Promise<void> {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    chmodSync(socketPath, mode);
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    );
  }

  it("resolves default proto state directory from SIGO_STATE_DIR or <home>/.sigo-host", () => {
    expect(DEFAULT_RUST_STATE_DIR_NAME).toBe(".sigo-host");
    expect(defaultProtoStateDirectory({ SIGO_STATE_DIR: "/custom/state" }, "/Users/alice")).toBe(
      "/custom/state",
    );
    expect(defaultProtoStateDirectory({ SIGO_STATE_DIR: "" }, "/Users/alice")).toBe(
      join("/Users/alice", ".sigo-host"),
    );
    expect(defaultProtoStateDirectory({}, "/Users/alice")).toBe(join("/Users/alice", ".sigo-host"));
  });

  it("uses direct <canonical>/daemon.sock when within sun_path ceiling and /tmp/sigo-<euid>/<sha256>.sock when over ceiling", () => {
    const root = makePrivateTempDir("sigo-p");
    const canonicalRoot = realpathSync(root);

    const shortEndpoint = resolveDaemonSocketEndpoint(root);
    expect(shortEndpoint.isFallback).toBe(false);
    expect(shortEndpoint.path).toBe(join(canonicalRoot, DAEMON_SOCKET_FILE));
    expect(Buffer.byteLength(shortEndpoint.path, "utf8")).toBeLessThanOrEqual(
      MAX_DIRECT_SOCKET_PATH_BYTES,
    );

    const deep = join(
      root,
      "a_very_long_directory_segment_1234567890",
      "another_very_long_directory_segment_1234567890",
      "state",
    );
    const canonicalDeep = join(
      canonicalRoot,
      "a_very_long_directory_segment_1234567890",
      "another_very_long_directory_segment_1234567890",
      "state",
    );
    const expectedHash = createHash("sha256")
      .update(Buffer.from(canonicalDeep, "utf8"))
      .digest("hex");
    const longEndpoint = resolveDaemonSocketEndpoint(deep);

    expect(longEndpoint.isFallback).toBe(true);
    expect(longEndpoint.path).toBe(join(fallbackSocketDir(), `${expectedHash}.sock`));
  });

  it("reports missing without creating files on a fresh non-existent state directory", () => {
    const fresh = join("/tmp", `sigo-fresh-${process.pid}-${Date.now()}`);
    expect(existsSync(fresh)).toBe(false);
    expect(() => inspectNativeDaemonSocket(fresh)).toThrow(UnixSocketSecurityError);
    expect(() => inspectNativeDaemonSocket(fresh)).toThrow(
      expect.objectContaining({ code: "missing" }),
    );
    expect(existsSync(fresh)).toBe(false);
  });

  it("accepts a 0700 parent directory with a 0600 socket and rejects unsafe modes or symlinks", async () => {
    const dir = makePrivateTempDir("sigo-sec");
    const endpoint = resolveDaemonSocketEndpoint(dir);
    await bindUnixSocket(endpoint.path, 0o600);

    expect(inspectNativeDaemonSocket(dir)).toEqual(endpoint);

    // Unsafe socket mode (0644) must be rejected.
    chmodSync(endpoint.path, 0o644);
    expect(() => inspectNativeDaemonSocket(dir)).toThrow(
      expect.objectContaining({ code: "unsafe_mode" }),
    );
    chmodSync(endpoint.path, 0o600);

    // Unsafe parent directory mode (0755) must be rejected.
    chmodSync(dir, 0o755);
    expect(() => inspectNativeDaemonSocket(dir)).toThrow(
      expect.objectContaining({ code: "unsafe_mode" }),
    );
    chmodSync(dir, 0o700);

    // Regular file instead of socket must be rejected.
    const fileDir = makePrivateTempDir("sigo-reg");
    writeFileSync(join(fileDir, DAEMON_SOCKET_FILE), "not a socket", { mode: 0o600 });
    expect(() => inspectNativeDaemonSocket(fileDir)).toThrow(
      expect.objectContaining({ code: "unexpected_file" }),
    );
  });

  it("accepts a valid atomic generation symlink target and rejects invalid symlink targets", async () => {
    const dir = makePrivateTempDir("sigo-gen");
    const genName = "daemon-0123456789abcdef.sock";
    await bindUnixSocket(join(dir, genName), 0o600);
    symlinkSync(genName, join(dir, DAEMON_SOCKET_FILE));

    const inspected = inspectNativeDaemonSocket(dir);
    expect(inspected.isFallback).toBe(false);
    expect(inspected.path).toBe(join(realpathSync(dir), DAEMON_SOCKET_FILE));

    // Invalid symlink target containing path separator must be rejected.
    const badDir = makePrivateTempDir("sigo-badgen");
    const nested = join(badDir, "sub");
    mkdirSync(nested, { mode: 0o700 });
    await bindUnixSocket(join(nested, genName), 0o600);
    symlinkSync(`sub/${genName}`, join(badDir, DAEMON_SOCKET_FILE));
    expect(() => inspectNativeDaemonSocket(badDir)).toThrow(
      expect.objectContaining({ code: "unexpected_file" }),
    );
  });
});
