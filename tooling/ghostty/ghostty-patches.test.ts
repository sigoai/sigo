import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { sha256 } from "./pinned-archive.ts";

const checker = fileURLToPath(new URL("./ghostty.ts", import.meta.url));

function verifyFixture(
  recordedHash: string,
  source: string,
  patch = "--- a/fixture.txt\n+++ b/fixture.txt\n@@ -1 +1 @@\n-original\n+updated\n",
): string {
  const root = mkdtempSync(join(tmpdir(), "sigo-ghostty-check-"));
  const pinnedSource = join(root, "source");
  const patches = join(root, "patches");
  const commit = "a".repeat(40);
  try {
    mkdirSync(pinnedSource);
    mkdirSync(patches);
    writeFileSync(join(pinnedSource, ".sigo-ghostty-commit"), commit);
    writeFileSync(join(pinnedSource, "fixture.txt"), source);
    writeFileSync(join(patches, "fixture.patch"), patch);
    writeFileSync(
      join(root, "ghostty.json"),
      JSON.stringify({
        commit,
        sha256: "0".repeat(64),
        zig: { version: "0.16.0", sha256: {} },
        patches: [
          {
            file: "fixture.patch",
            sha256: recordedHash,
            targets: ["android", "ios", "macos", "wasm"],
          },
        ],
      }),
    );
    const output = execFileSync(process.execPath, [checker, "--check-patches", root], {
      env: { ...process.env, GHOSTTY_SRC: pinnedSource },
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    expect(readFileSync(join(pinnedSource, "fixture.txt"), "utf8")).toBe(source);
    return output;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("Ghostty patch quality gate", () => {
  const hash = "0d4d304d5b83b32c48ac4457c90ce1b7ac79a42ba5bb885e07b836566048f342";

  it("validates each platform's patches without changing cached source", () => {
    expect(verifyFixture(hash, "original\n")).toContain(
      "Verified Ghostty patches for WebAssembly, iOS, Android, and macOS.",
    );
  });

  it("checks whether a file added by a patch already exists", () => {
    const patch = "--- /dev/null\n+++ b/fixture.txt\n@@ -0,0 +1 @@\n+new\n";
    expect(() => verifyFixture(sha256(Buffer.from(patch)), "original\n", patch)).toThrow(
      /fixture.patch.*does not apply/,
    );
  });

  it("includes the source of a rename when checking the patch", () => {
    const patch = [
      "diff --git a/fixture.txt b/moved.txt",
      "similarity index 100%",
      "rename from fixture.txt",
      "rename to moved.txt",
      "",
    ].join("\n");
    expect(verifyFixture(sha256(Buffer.from(patch)), "original\n", patch)).toContain(
      "Verified Ghostty patches",
    );
  });

  it("rejects a patch whose bytes differ from the recorded checksum", () => {
    expect(() => verifyFixture("0".repeat(64), "original\n")).toThrow(/fixture.patch.*SHA-256/);
  });

  it("rejects a checksum-matching patch that does not apply", () => {
    expect(() => verifyFixture(hash, "diverged\n")).toThrow(/fixture.patch.*does not apply/);
  });
});
