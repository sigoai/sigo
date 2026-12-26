import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { retry } from "./pinned-archive.ts";
import {
  prepareGhosttySource,
  prepareGhosttyZig,
  sha256,
  zigTargetForCargoTriple,
} from "./toolchain.ts";

let root: string;
const commit = "a".repeat(40);
const zig = { version: "0.16.0", sha256: {} };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-ghostty-cache-test-"));
  vi.stubEnv("XDG_CACHE_HOME", join(root, "cache"));
  vi.stubEnv("GHOSTTY_SRC", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

function sourceArchive(content: string) {
  const source = mkdtempSync(join(root, "source-"));
  writeFileSync(join(source, "build.zig"), content);
  const bytes = execFileSync("tar", ["-czf", "-", "-C", source, "."]);
  return { bytes, pin: { commit, sha256: sha256(bytes), zig, patches: [] } };
}

it("uses the newly pinned archive when its digest changes for the same commit", async () => {
  const original = sourceArchive("original");
  const updated = sourceArchive("updated");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(new Uint8Array(original.bytes)))
      .mockResolvedValueOnce(new Response(new Uint8Array(updated.bytes))),
  );

  const first = join(root, "first-build");
  await prepareGhosttySource(first, original.pin, "wasm");
  expect(readFileSync(join(first, "build.zig"), "utf8")).toBe("original");

  const second = join(root, "second-build");
  await prepareGhosttySource(second, updated.pin, "macos");
  expect(readFileSync(join(second, "build.zig"), "utf8")).toBe("updated");
});

it("rejects an incomplete Zig cache instead of handing a missing compiler to the build", async () => {
  const binary = process.platform === "win32" ? "zig.exe" : "zig";
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const os =
    process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
  const host = `${arch}-${os}`;
  const source = mkdtempSync(join(root, "zig-"));
  writeFileSync(join(source, binary), "compiler fixture", { mode: 0o755 });
  const bytes = execFileSync("tar", ["-czf", "-", "-C", source, "."]);
  const checksum = sha256(bytes);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Uint8Array(bytes))));
  const cache = join(root, "cache", "sigo", "zig", `zig-${host}-${zig.version}-${checksum}`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, "incomplete"), "left by another build");

  await expect(
    prepareGhosttyZig({
      commit,
      sha256: "0".repeat(64),
      zig: { ...zig, sha256: { [host]: checksum } },
      patches: [],
    }),
  ).rejects.toThrow(/incomplete.*Zig|Zig.*incomplete/i);
});

it("maps Cargo target triples to Zig target triples and rejects unknown targets", () => {
  expect(zigTargetForCargoTriple("aarch64-apple-darwin")).toBe("aarch64-macos");
  expect(zigTargetForCargoTriple("x86_64-unknown-linux-gnu")).toBe("x86_64-linux-gnu");
  expect(() => zigTargetForCargoTriple("sparc-unknown-none")).toThrow(/Unsupported Cargo target/);
});

it("retries a step that fails for a short time and reports the last failure", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const recovers = vi
    .fn<() => string>()
    .mockImplementationOnce(() => {
      throw new Error("HttpConnectionClosing");
    })
    .mockReturnValueOnce("archive");
  await expect(retry("download Zig", recovers, [0, 0])).resolves.toBe("archive");
  expect(recovers).toHaveBeenCalledTimes(2);

  const fails = vi.fn<() => string>(() => {
    throw new Error("HTTP 503");
  });
  await expect(retry("download Zig", fails, [0, 0])).rejects.toThrow("HTTP 503");
  expect(fails).toHaveBeenCalledTimes(3);
});
