import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readAppVersionInfo,
  resolveCandidateIdentity,
  sha256FileHex,
  sha256Hex,
} from "./candidate.ts";

const roots: string[] = [];
const runner = {
  machine: "Mac14,6",
  chip: "Apple M2 Max",
  os: "macOS 27.2.1 (26B131)",
  hcVersion: "hc 0.1.23",
};

function makeApp(name = "0.1.27"): string {
  const root = mkdtempSync(join(tmpdir(), "sigo-candidate-test-"));
  roots.push(root);
  const app = join(root, "Sigo.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents", "MacOS", "Sigo"), "binary-v1");
  writeFileSync(
    join(app, "Contents", "Info.plist"),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<plist version="1.0"><dict>',
      "<key>CFBundleShortVersionString</key>",
      `<string>${name}</string>`,
      "<key>CFBundleVersion</key>",
      "<string>42</string>",
      "</dict></plist>",
    ].join("\n"),
  );
  return app;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("candidate identity binding", () => {
  const head = "a".repeat(40);

  it("reads version metadata and binds commit, app digest, and archive digest", () => {
    const app = makeApp("0.1.27");
    expect(readAppVersionInfo(app)).toEqual({
      version: "0.1.27",
      build: "42",
      source: "info-plist",
    });

    const archive = join(app, "..", "Sigo-0.1.27-macos-aarch64.tar.gz");
    writeFileSync(archive, "archive-bytes");
    const identity = resolveCandidateIdentity({
      appBundlePath: app,
      appMode: "release",
      runner,
      repoRoot: app,
      candidateCommit: head.toUpperCase(),
      packageArchivePath: archive,
      readGit: () => ({ head, dirty: false }),
      capturedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(identity.candidateCommit).toBe(head);
    expect(identity.commitMatchesRepo).toBe(true);
    expect(identity.commitExplicit).toBe(true);
    expect(identity.packageVersion).toBe("0.1.27");
    expect(identity.packageBuild).toBe("42");
    expect(identity.packageDigestSource).toBe("archive");
    expect(identity.packageDigestSha256).toBe(sha256Hex("archive-bytes"));
    expect(identity.packageArchiveBytes).toBe(Buffer.byteLength("archive-bytes"));
    expect(identity.appExecutableDigestSha256).toBe(
      sha256FileHex(join(app, "Contents/MacOS/Sigo")),
    );
    expect(identity.appBundleDigestSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(identity.runner.nodeVersion).toBe(process.version);
  });

  it("rejects malformed commit/digest, version mismatch, and digest mismatch", () => {
    const app = makeApp("0.1.27");
    const base = {
      appBundlePath: app,
      appMode: "automation" as const,
      runner,
      repoRoot: app,
      readGit: () => ({ head, dirty: true }),
    };
    expect(() => resolveCandidateIdentity({ ...base, candidateCommit: "abc1234" })).toThrow(
      /40-character Git commit/,
    );
    expect(() => resolveCandidateIdentity({ ...base, packageDigest: "xyz" })).toThrow(
      /SHA-256 hex digest/,
    );
    expect(() => resolveCandidateIdentity({ ...base, packageVersion: "0.1.28" })).toThrow(
      /does not match packaged app version/,
    );
    const archive = join(app, "..", "archive.tar.gz");
    writeFileSync(archive, "archive");
    expect(() =>
      resolveCandidateIdentity({
        ...base,
        packageArchivePath: archive,
        packageDigest: "b".repeat(64),
      }),
    ).toThrow(/does not match archive sha256/);
    const implicit = resolveCandidateIdentity(base);
    expect(implicit.commitMatchesRepo).toBe(true);
    expect(implicit.commitExplicit).toBe(false);
    expect(implicit.gitDirty).toBe(true);
    expect(implicit.packageDigestSource).toBe("app-bundle");
  });

  it("falls back to nsh.json version and fails when no metadata or commit exists", () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-candidate-nsh-"));
    roots.push(root);
    const app = join(root, "Sigo.app");
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(app, "Contents", "MacOS", "Sigo"), "bin");
    writeFileSync(
      join(app, "Contents", "nsh.json"),
      JSON.stringify({ version: "0.1.27", build: 7 }),
    );
    expect(readAppVersionInfo(app)).toEqual({
      version: "0.1.27",
      build: "7",
      source: "nsh.json",
    });
    expect(() =>
      resolveCandidateIdentity({
        appBundlePath: app,
        appMode: "release",
        runner,
        repoRoot: root,
        readGit: () => undefined,
      }),
    ).toThrow(/Could not resolve candidate commit/);
    const identity = resolveCandidateIdentity({
      appBundlePath: app,
      appMode: "release",
      runner,
      repoRoot: root,
      candidateCommit: head,
      readGit: () => ({ head, dirty: false }),
    });
    expect(identity.commitMatchesRepo).toBe(true);
  });
});
