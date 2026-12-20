import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { readAdrWaiver, runProtoBreaking } from "./proto-breaking.mjs";

function createBreakingProtoFixture({ withWaiver = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "sigo-proto-breaking-fixture-"));
  const runGit = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
      stdio: "pipe",
    });

  runGit("init", "-q", "-b", "main");
  writeFileSync(
    path.join(dir, "buf.yaml"),
    "version: v2\nmodules:\n  - path: proto\nbreaking:\n  use:\n    - FILE\n",
  );
  mkdirSync(path.join(dir, "proto", "demo", "v1"), { recursive: true });
  writeFileSync(
    path.join(dir, "proto", "demo", "v1", "demo.proto"),
    'syntax = "proto3";\npackage demo.v1;\nmessage Ping { string id = 1; }\n',
  );
  runGit("add", ".");
  runGit("commit", "-q", "-m", "initial proto");

  // Introduce a real breaking change (field type change) without committing to main.
  writeFileSync(
    path.join(dir, "proto", "demo", "v1", "demo.proto"),
    'syntax = "proto3";\npackage demo.v1;\nmessage Ping { int32 id = 1; }\n',
  );
  if (withWaiver) {
    writeFileSync(
      path.join(dir, "proto", "ADR-0081-BREAKING-CUTOVER.json"),
      JSON.stringify({ adr: "0081", reason: "Test cutover waiver" }),
    );
  }
  return dir;
}

describe("proto:breaking fail-closed enforcement (ADR-0084)", () => {
  test("fails closed with real buf breaking when the ADR-0081 waiver is absent", () => {
    const dir = createBreakingProtoFixture();
    try {
      const warnings = [];
      const result = runProtoBreaking({
        cwd: dir,
        env: {},
        stdio: "pipe",
        warn: (msg) => warnings.push(msg),
      });

      expect(result.bufStatus).not.toBe(0);
      expect(result.exitCode).toBe(result.bufStatus);
      expect(warnings).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  test("fails closed unconditionally when buf reports breaking changes without a waiver", () => {
    const warnings = [];
    const result = runProtoBreaking({
      env: {},
      waiverPath: null,
      targetRef: "HEAD",
      runBuf: () => ({ status: 100 }),
      warn: (msg) => warnings.push(msg),
    });

    expect(result.exitCode).toBe(100);
    expect(warnings).toEqual([]);
  });

  test("allows breaking changes only when an explicit ADR-0081 waiver is present", () => {
    const dir = createBreakingProtoFixture({ withWaiver: true });
    try {
      const warnings = [];
      const result = runProtoBreaking({
        cwd: dir,
        env: {},
        targetRef: "HEAD",
        runBuf: () => ({ status: 100 }),
        warn: (msg) => warnings.push(msg),
      });

      expect(result.exitCode).toBe(0);
      expect(warnings.some((msg) => msg.includes("ADR-0081"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("warns to remove the waiver once no breaking changes remain against targetRef", () => {
    const dir = createBreakingProtoFixture({ withWaiver: true });
    try {
      const warnings = [];
      const result = runProtoBreaking({
        cwd: dir,
        env: {},
        targetRef: "HEAD",
        runBuf: () => ({ status: 0 }),
        warn: (msg) => warnings.push(msg),
      });

      expect(result.exitCode).toBe(0);
      expect(warnings.some((msg) => msg.includes("remove it now"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects malformed or non-ADR-0081 waiver files", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sigo-proto-breaking-"));
    try {
      const badJson = path.join(dir, "bad.json");
      writeFileSync(badJson, "{not-json");
      expect(() => readAdrWaiver({ env: {}, waiverPath: badJson })).toThrow(/Invalid/);

      const wrongAdr = path.join(dir, "wrong-adr.json");
      writeFileSync(wrongAdr, JSON.stringify({ adr: "9999", reason: "wrong" }));
      expect(() => readAdrWaiver({ env: {}, waiverPath: wrongAdr })).toThrow(/must declare/);

      const missingFile = path.join(dir, "missing.json");
      expect(readAdrWaiver({ env: {}, waiverPath: missingFile })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
