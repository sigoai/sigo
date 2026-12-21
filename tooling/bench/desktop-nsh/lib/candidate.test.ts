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

  it("binds the verified signed release package, manifest, and measured Host daemon identity", () => {
    const app = makeApp("0.1.27");
    const root = app.slice(0, app.lastIndexOf("/"));
    const archive = join(root, "Sigo-0.1.27-macos-aarch64.tar.gz");
    writeFileSync(archive, "archive-bytes");
    const signedApp = join(root, "signed", "Sigo.app");
    mkdirSync(join(signedApp, "Contents", "MacOS"), { recursive: true });
    mkdirSync(join(signedApp, "Contents", "Resources", "host-daemon"), { recursive: true });
    writeFileSync(join(signedApp, "Contents", "MacOS", "Sigo"), "signed-release-binary");
    writeFileSync(join(signedApp, "Contents", "Resources", "host-daemon", "sigo"), "signed-daemon");
    writeFileSync(
      join(signedApp, "Contents", "Info.plist"),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<plist version="1.0"><dict>',
        "<key>CFBundleShortVersionString</key>",
        "<string>0.1.27</string>",
        "</dict></plist>",
      ].join("\n"),
    );
    const measuredDaemon = join(root, "measured-sigo");
    writeFileSync(measuredDaemon, "signed-daemon");
    const manifest = join(root, "release-manifest.json");
    writeFileSync(
      manifest,
      JSON.stringify({
        version: "0.1.27",
        commit: head,
        tag: "desktop-v0.1.27",
        workflow: "https://example.test/actions/runs/1",
        files: [
          {
            name: "Sigo-0.1.27-macos-aarch64.tar.gz",
            size: Buffer.byteLength("archive-bytes"),
            sha256: sha256Hex("archive-bytes"),
          },
        ],
      }),
    );
    const identity = resolveCandidateIdentity({
      appBundlePath: app,
      appMode: "automation",
      runner,
      repoRoot: app,
      candidateCommit: head,
      packageArchivePath: archive,
      packageVersion: "0.1.27",
      signedPackageAppPath: signedApp,
      signedPackageManifestPath: manifest,
      daemonBinaryPath: measuredDaemon,
      readGit: () => ({ head, dirty: false }),
      capturedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(identity.signedPackage).toMatchObject({
      verified: true,
      manifestCommit: head,
      manifestVersion: "0.1.27",
      manifestTag: "desktop-v0.1.27",
      archiveName: "Sigo-0.1.27-macos-aarch64.tar.gz",
      archiveSha256: sha256Hex("archive-bytes"),
      daemonExecutableDigestSha256: sha256FileHex(measuredDaemon),
      measuredDaemonExecutableDigestSha256: sha256FileHex(measuredDaemon),
    });
    expect(identity.signedPackage?.appBundleDigestSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(identity.signedPackage?.appExecutableDigestSha256).toMatch(/^[0-9a-f]{64}$/);

    const badDaemon = join(root, "other-sigo");
    writeFileSync(badDaemon, "unsigned-rebuilt-daemon");
    expect(() =>
      resolveCandidateIdentity({
        appBundlePath: app,
        appMode: "automation",
        runner,
        repoRoot: app,
        candidateCommit: head,
        packageArchivePath: archive,
        packageVersion: "0.1.27",
        signedPackageAppPath: signedApp,
        signedPackageManifestPath: manifest,
        daemonBinaryPath: badDaemon,
        readGit: () => ({ head, dirty: false }),
      }),
    ).toThrow(/is not the signed package's bundled daemon/);

    const badManifest = join(root, "other-manifest.json");
    writeFileSync(
      badManifest,
      JSON.stringify({
        version: "0.1.27",
        commit: "b".repeat(40),
        tag: "desktop-v0.1.27",
        workflow: "https://example.test/actions/runs/1",
        files: [
          {
            name: "Sigo-0.1.27-macos-aarch64.tar.gz",
            size: Buffer.byteLength("archive-bytes"),
            sha256: sha256Hex("archive-bytes"),
          },
        ],
      }),
    );
    expect(() =>
      resolveCandidateIdentity({
        appBundlePath: app,
        appMode: "automation",
        runner,
        repoRoot: app,
        candidateCommit: head,
        packageArchivePath: archive,
        packageVersion: "0.1.27",
        signedPackageAppPath: signedApp,
        signedPackageManifestPath: badManifest,
        daemonBinaryPath: measuredDaemon,
        readGit: () => ({ head, dirty: false }),
      }),
    ).toThrow(/Signed release manifest commit/);

    expect(() =>
      resolveCandidateIdentity({
        appBundlePath: app,
        appMode: "automation",
        runner,
        repoRoot: app,
        candidateCommit: head,
        packageArchivePath: archive,
        packageVersion: "0.1.27",
        signedPackageAppPath: signedApp,
        readGit: () => ({ head, dirty: false }),
      }),
    ).toThrow(/requires both --signed-package-app/);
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
