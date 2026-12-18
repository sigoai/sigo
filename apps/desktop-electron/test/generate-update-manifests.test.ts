import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  generateUpdateManifests,
  parseCliArgs,
  UpdateManifestGenerationError,
} from "../scripts/generate-update-manifests.ts";
import { updateManifestSchema } from "../src/update-manifest.ts";

const SCRIPT_PATH = resolve(import.meta.dirname, "../scripts/generate-update-manifests.ts");

function sha512Base64(data: Buffer): string {
  return createHash("sha512").update(data).digest("base64");
}

function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function makeZipBytes(label: string): Buffer {
  // Minimal ZIP local file header signature (PK\x03\x04) followed by payload bytes.
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(label, "utf8")]);
}

function makeElfBytes(label: string): Buffer {
  // ELF magic header (\x7fELF) followed by payload bytes.
  return Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.from(label, "utf8")]);
}

function makeAppImageWithEmbeddedBlockmap(label: string): {
  bytes: Buffer;
  blockMapSize: number;
} {
  const base = makeElfBytes(label);
  const blockMapJson = JSON.stringify({
    version: "2",
    files: [
      {
        name: "file",
        offset: 0,
        checksums: ["AAAAAAAAAAAAAAAAAAAAAAAA"],
        sizes: [base.length],
      },
    ],
  });
  const compressed = deflateRawSync(Buffer.from(blockMapJson, "utf8"));
  const sizeTrailer = Buffer.alloc(4);
  sizeTrailer.writeUInt32BE(compressed.length, 0);
  return {
    bytes: Buffer.concat([base, compressed, sizeTrailer]),
    blockMapSize: compressed.length,
  };
}

function makeGzipBlockmap(totalSize: number): Buffer {
  const payload = JSON.stringify({
    version: "2",
    files: [
      {
        name: "file",
        offset: 0,
        checksums: ["AAAAAAAAAAAAAAAAAAAAAAAA"],
        sizes: [totalSize],
      },
    ],
  });
  return gzipSync(Buffer.from(payload, "utf8"));
}

function populateFivePlatformArtifacts(
  dir: string,
  version: string,
): {
  macArm64Zip: Buffer;
  macX64Zip: Buffer;
  linuxX64AppImage: Buffer;
  linuxArm64AppImage: Buffer;
} {
  const macArm64Zip = makeZipBytes(`mac-arm64-${version}`);
  const macX64Zip = makeZipBytes(`mac-x64-${version}`);
  const linuxX64AppImage = makeElfBytes(`linux-x64-${version}`);
  const linuxArm64AppImage = makeElfBytes(`linux-arm64-${version}`);

  writeFileSync(join(dir, `Sigo-${version}-mac-arm64.zip`), macArm64Zip);
  writeFileSync(
    join(dir, `Sigo-${version}-mac-arm64.zip.blockmap`),
    makeGzipBlockmap(macArm64Zip.length),
  );
  writeFileSync(join(dir, `Sigo-${version}-mac-x64.zip`), macX64Zip);
  writeFileSync(
    join(dir, `Sigo-${version}-mac-x64.zip.blockmap`),
    makeGzipBlockmap(macX64Zip.length),
  );
  writeFileSync(join(dir, `Sigo-${version}-linux-x64.AppImage`), linuxX64AppImage);
  writeFileSync(join(dir, `Sigo-${version}-linux-arm64.AppImage`), linuxArm64AppImage);

  // Manual installers that sit in the same CI release directory.
  writeFileSync(join(dir, `Sigo-${version}-mac-arm64.dmg`), Buffer.from("dmg-arm64", "utf8"));
  writeFileSync(join(dir, `Sigo-${version}-mac-x64.dmg`), Buffer.from("dmg-x64", "utf8"));
  writeFileSync(
    join(dir, `Sigo-${version}-win-x64.unsigned.exe`),
    Buffer.from("MZ-win-x64", "utf8"),
  );

  return { macArm64Zip, macX64Zip, linuxX64AppImage, linuxArm64AppImage };
}

describe("generateUpdateManifests", () => {
  let root: string;
  let artifactsDir: string;
  let outputDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-update-manifests-"));
    artifactsDir = join(root, "artifacts");
    outputDir = join(root, "out");
    mkdirSync(artifactsDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("generates dual-arch latest-mac.yml, Linux YAMLs, and validated manifest.json from five-platform artifacts", async () => {
    const version = "0.2.0";
    const publishedAt = "2026-04-12T10:30:00.000Z";
    const fixtures = populateFivePlatformArtifacts(artifactsDir, version);

    const result = await generateUpdateManifests({
      version,
      artifactsDir,
      outputDir,
      publishedAt,
    });

    const macX64Sha = sha512Base64(fixtures.macX64Zip);
    const macArm64Sha = sha512Base64(fixtures.macArm64Zip);
    const linuxX64Sha = sha512Base64(fixtures.linuxX64AppImage);
    const linuxArm64Sha = sha512Base64(fixtures.linuxArm64AppImage);

    const expectedLatestMac = [
      `version: ${version}`,
      "files:",
      `  - url: Sigo-${version}-mac-x64.zip`,
      `    sha512: ${macX64Sha}`,
      `    size: ${fixtures.macX64Zip.length}`,
      `  - url: Sigo-${version}-mac-arm64.zip`,
      `    sha512: ${macArm64Sha}`,
      `    size: ${fixtures.macArm64Zip.length}`,
      `path: Sigo-${version}-mac-x64.zip`,
      `sha512: ${macX64Sha}`,
      `releaseDate: '${publishedAt}'`,
      "",
    ].join("\n");

    const expectedLatestLinux = [
      `version: ${version}`,
      "files:",
      `  - url: Sigo-${version}-linux-x64.AppImage`,
      `    sha512: ${linuxX64Sha}`,
      `    size: ${fixtures.linuxX64AppImage.length}`,
      `path: Sigo-${version}-linux-x64.AppImage`,
      `sha512: ${linuxX64Sha}`,
      `releaseDate: '${publishedAt}'`,
      "",
    ].join("\n");

    const expectedLatestLinuxArm64 = [
      `version: ${version}`,
      "files:",
      `  - url: Sigo-${version}-linux-arm64.AppImage`,
      `    sha512: ${linuxArm64Sha}`,
      `    size: ${fixtures.linuxArm64AppImage.length}`,
      `path: Sigo-${version}-linux-arm64.AppImage`,
      `sha512: ${linuxArm64Sha}`,
      `releaseDate: '${publishedAt}'`,
      "",
    ].join("\n");

    expect(readFileSync(join(outputDir, "latest-mac.yml"), "utf8")).toBe(expectedLatestMac);
    expect(readFileSync(join(outputDir, "latest-linux.yml"), "utf8")).toBe(expectedLatestLinux);
    expect(readFileSync(join(outputDir, "latest-linux-arm64.yml"), "utf8")).toBe(
      expectedLatestLinuxArm64,
    );

    const parsedManifest = updateManifestSchema.parse(
      JSON.parse(readFileSync(join(outputDir, "manifest.json"), "utf8")),
    );
    const releaseUrl = `https://github.com/sigoai/sigo/releases/tag/desktop-v${version}`;
    expect(parsedManifest).toEqual({
      schemaVersion: 1,
      channel: "stable",
      version,
      publishedAt,
      paused: false,
      releaseNotesUrl: releaseUrl,
      feedPath: `releases/v${version}/`,
      platforms: {
        "darwin-arm64": { mode: "auto", downloadUrl: releaseUrl },
        "darwin-x64": { mode: "auto", downloadUrl: releaseUrl },
        "linux-x64": { mode: "auto", downloadUrl: releaseUrl },
        "linux-arm64": { mode: "auto", downloadUrl: releaseUrl },
        "win32-x64": { mode: "manual", downloadUrl: releaseUrl },
      },
    });
    expect(result.manifest).toEqual(parsedManifest);
  });

  test("is byte-for-byte deterministic, supports minimumVersion, channelManifestPath, and embedded AppImage blockMapSize", async () => {
    const version = "1.4.0";
    const publishedAt = "2026-05-01T08:00:00.000Z";
    populateFivePlatformArtifacts(artifactsDir, version);

    const linuxX64 = makeAppImageWithEmbeddedBlockmap(`linux-x64-diff-${version}`);
    const linuxArm64 = makeAppImageWithEmbeddedBlockmap(`linux-arm64-diff-${version}`);
    writeFileSync(join(artifactsDir, `Sigo-${version}-linux-x64.AppImage`), linuxX64.bytes);
    writeFileSync(join(artifactsDir, `Sigo-${version}-linux-arm64.AppImage`), linuxArm64.bytes);

    const outA = join(root, "out-a");
    const outB = join(root, "out-b");
    const channelManifestA = join(root, "channel-a", "stable", "manifest.json");
    const channelManifestB = join(root, "channel-b", "stable", "manifest.json");

    const runA = await generateUpdateManifests({
      version,
      artifactsDir,
      outputDir: outA,
      channelManifestPath: channelManifestA,
      publishedAt,
      minimumVersion: "1.2.0",
    });
    const runB = await generateUpdateManifests({
      version,
      artifactsDir,
      outputDir: outB,
      channelManifestPath: channelManifestB,
      publishedAt,
      minimumVersion: "1.2.0",
    });

    expect(runA.manifest.minimumVersion).toBe("1.2.0");
    expect(runB.manifest).toEqual(runA.manifest);
    expect(runA.artifacts.linuxX64AppImage.blockMapSize).toBe(linuxX64.blockMapSize);
    expect(runA.artifacts.linuxArm64AppImage.blockMapSize).toBe(linuxArm64.blockMapSize);
    expect(runA.latestLinuxYml).toContain(`    blockMapSize: ${linuxX64.blockMapSize}\n`);
    expect(runA.latestLinuxArm64Yml).toContain(`    blockMapSize: ${linuxArm64.blockMapSize}\n`);

    for (const fileName of [
      "latest-mac.yml",
      "latest-linux.yml",
      "latest-linux-arm64.yml",
      "manifest.json",
    ]) {
      expect(readFileSync(join(outA, fileName), "utf8")).toBe(
        readFileSync(join(outB, fileName), "utf8"),
      );
    }
    expect(readFileSync(channelManifestA, "utf8")).toBe(
      readFileSync(join(outA, "manifest.json"), "utf8"),
    );
    expect(readFileSync(channelManifestB, "utf8")).toBe(readFileSync(channelManifestA, "utf8"));
  });

  test.each([
    "Sigo-0.2.0-mac-arm64.zip",
    "Sigo-0.2.0-mac-arm64.zip.blockmap",
    "Sigo-0.2.0-mac-x64.zip",
    "Sigo-0.2.0-mac-x64.zip.blockmap",
    "Sigo-0.2.0-linux-x64.AppImage",
    "Sigo-0.2.0-linux-arm64.AppImage",
  ])("fails fast with missing_artifact when %s is missing", async (missingFile) => {
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");
    unlinkSync(join(artifactsDir, missingFile));

    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "missing_artifact" &&
        error.message.includes(missingFile),
    );
  });

  test.each(["0.0.0", "1.2", "01.2.3", "1.2.3-beta.1", "v1.2.3", ""])(
    "fails fast with invalid_version for %j",
    async (badVersion) => {
      await expect(
        generateUpdateManifests({
          version: badVersion,
          artifactsDir,
          outputDir,
          publishedAt: "2026-04-12T10:30:00.000Z",
        }),
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof UpdateManifestGenerationError && error.code === "invalid_version",
      );
    },
  );

  test("rejects minimumVersion greater than version, invalid publishedAt, and disallowed releaseNotesUrl", async () => {
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");

    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
        minimumVersion: "0.3.0",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError && error.code === "invalid_options",
    );

    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "not-a-timestamp",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError && error.code === "invalid_options",
    );

    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
        releaseNotesUrl: "https://evil.example.com/release",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError && error.code === "invalid_options",
    );
  });

  test("fails fast with filename_mismatch when artifacts directory contains mismatched or prerelease Sigo files", async () => {
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");
    writeFileSync(join(artifactsDir, "Sigo-0.1.9-mac-arm64.zip"), makeZipBytes("stale"));

    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "filename_mismatch" &&
        error.message.includes("Sigo-0.1.9-mac-arm64.zip"),
    );

    unlinkSync(join(artifactsDir, "Sigo-0.1.9-mac-arm64.zip"));
    writeFileSync(join(artifactsDir, "Sigo-0.2.0-beta.1-mac-arm64.zip"), makeZipBytes("beta"));

    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "filename_mismatch" &&
        error.message.includes("Sigo-0.2.0-beta.1-mac-arm64.zip"),
    );
  });

  test("fails fast with corrupt_artifact on empty files, bad headers, bad gzip blockmap, or blockmap size mismatch", async () => {
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");

    // Empty file
    writeFileSync(join(artifactsDir, "Sigo-0.2.0-mac-arm64.zip"), Buffer.alloc(0));
    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError && error.code === "corrupt_artifact",
    );

    // Invalid ZIP header
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");
    writeFileSync(join(artifactsDir, "Sigo-0.2.0-mac-x64.zip"), Buffer.from("not-a-zip", "utf8"));
    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "corrupt_artifact" &&
        error.message.includes("ZIP"),
    );

    // Invalid ELF AppImage header
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");
    writeFileSync(
      join(artifactsDir, "Sigo-0.2.0-linux-x64.AppImage"),
      Buffer.from("not-an-appimage", "utf8"),
    );
    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "corrupt_artifact" &&
        error.message.includes("ELF"),
    );

    // Corrupt gzip blockmap
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");
    writeFileSync(
      join(artifactsDir, "Sigo-0.2.0-mac-arm64.zip.blockmap"),
      Buffer.from("not-gzip", "utf8"),
    );
    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "corrupt_artifact" &&
        error.message.includes("gzip"),
    );

    // Blockmap total chunk size does not match zip byte size
    populateFivePlatformArtifacts(artifactsDir, "0.2.0");
    writeFileSync(join(artifactsDir, "Sigo-0.2.0-mac-x64.zip.blockmap"), makeGzipBlockmap(999_999));
    await expect(
      generateUpdateManifests({
        version: "0.2.0",
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "corrupt_artifact" &&
        error.message.includes("does not match archive size"),
    );
  });

  test("verifies optional SHA256SUMS file and fails fast on checksum_mismatch", async () => {
    const version = "0.2.0";
    const fixtures = populateFivePlatformArtifacts(artifactsDir, version);
    const checksumsFile = join(root, "SHA256SUMS");

    writeFileSync(
      checksumsFile,
      [
        `${sha256Hex(fixtures.linuxX64AppImage)}  Sigo-${version}-linux-x64.AppImage`,
        `${sha256Hex(fixtures.linuxArm64AppImage)}  Sigo-${version}-linux-arm64.AppImage`,
      ].join("\n"),
      "utf8",
    );

    await expect(
      generateUpdateManifests({
        version,
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
        checksumsFile,
      }),
    ).resolves.toBeDefined();

    // Tamper with SHA-256 digest
    writeFileSync(checksumsFile, `${"0".repeat(64)}  Sigo-${version}-linux-x64.AppImage\n`, "utf8");

    await expect(
      generateUpdateManifests({
        version,
        artifactsDir,
        outputDir,
        publishedAt: "2026-04-12T10:30:00.000Z",
        checksumsFile,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof UpdateManifestGenerationError &&
        error.code === "checksum_mismatch" &&
        error.message.includes(`Sigo-${version}-linux-x64.AppImage`),
    );
  });

  test("parseCliArgs validates flags and CLI runs directly under Node native TypeScript", () => {
    const parsed = parseCliArgs([
      "--version",
      "0.3.0",
      "--artifacts-dir",
      artifactsDir,
      "--output-dir",
      outputDir,
      "--minimum-version",
      "0.2.0",
      "--published-at",
      "2026-06-01T00:00:00.000Z",
    ]);
    expect(parsed).toEqual({
      version: "0.3.0",
      artifactsDir,
      outputDir,
      minimumVersion: "0.2.0",
      publishedAt: "2026-06-01T00:00:00.000Z",
    });

    expect(() => parseCliArgs(["--artifacts-dir", artifactsDir])).toThrow(
      UpdateManifestGenerationError,
    );
    expect(() => parseCliArgs(["--unknown"])).toThrow(UpdateManifestGenerationError);

    populateFivePlatformArtifacts(artifactsDir, "0.3.0");
    const channelManifest = join(root, "channel", "manifest.json");
    const stdout = execFileSync(
      process.execPath,
      [
        SCRIPT_PATH,
        "--version",
        "0.3.0",
        "--artifacts-dir",
        artifactsDir,
        "--output-dir",
        outputDir,
        "--channel-manifest",
        channelManifest,
        "--minimum-version",
        "0.2.0",
        "--published-at",
        "2026-06-01T00:00:00.000Z",
      ],
      { encoding: "utf8" },
    );

    expect(stdout).toContain("Generated update manifests for v0.3.0");
    const manifest = updateManifestSchema.parse(JSON.parse(readFileSync(channelManifest, "utf8")));
    expect(manifest.version).toBe("0.3.0");
    expect(manifest.minimumVersion).toBe("0.2.0");
    expect(readFileSync(join(outputDir, "latest-mac.yml"), "utf8")).toContain("version: 0.3.0\n");

    unlinkSync(join(artifactsDir, "Sigo-0.3.0-mac-arm64.zip.blockmap"));
    const failed = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--version", "0.3.0", "--artifacts-dir", artifactsDir],
      { encoding: "utf8" },
    );
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("Sigo-0.3.0-mac-arm64.zip.blockmap");
  });
});
