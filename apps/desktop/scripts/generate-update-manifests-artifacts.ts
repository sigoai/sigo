import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  openSync,
  closeSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";

import { z } from "zod";

import { UpdateManifestGenerationError } from "./generate-update-manifests-error.ts";

export interface GeneratedArtifactDigest {
  fileName: string;
  sha512: string;
  sha256: string;
  size: number;
  blockMapSize?: number;
}

export const ZIP_LOCAL_HEADER_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
export const ELF_HEADER_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const MAX_EMBEDDED_BLOCKMAP_BYTES = 16 * 1024 * 1024;
const SHA256_LINE_RE = /^([0-9a-fA-F]{64}) [ *](.+)$/;
const SIGO_ARTIFACT_RE =
  /^Sigo-(.+)-(mac|linux|win)-(arm64|x64)\.(dmg|zip|zip\.blockmap|dmg\.blockmap|AppImage|unsigned\.exe|exe)$/;

const blockMapFileSchema = z.object({
  name: z.string().min(1),
  offset: z.number().int().nonnegative(),
  checksums: z.array(z.string().min(1)).min(1),
  sizes: z.array(z.number().int().positive()).min(1),
});

const blockMapSchema = z
  .object({
    version: z.literal("2"),
    files: z.array(blockMapFileSchema).min(1),
  })
  .superRefine((blockMap, ctx) => {
    for (let index = 0; index < blockMap.files.length; index += 1) {
      const file = blockMap.files[index];
      if (file && file.checksums.length !== file.sizes.length) {
        ctx.addIssue({
          code: "custom",
          path: ["files", index],
          message: "Blockmap checksums and sizes arrays must have equal length.",
        });
      }
    }
  });

function readHeaderBytes(filePath: string, length: number): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function readRegularNonEmptyFileSize(filePath: string, fileName: string): number {
  if (!existsSync(filePath)) {
    throw new UpdateManifestGenerationError(
      "missing_artifact",
      `Missing required release artifact: ${fileName}`,
    );
  }
  const stats = statSync(filePath);
  if (!stats.isFile()) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact is not a regular file: ${fileName}`,
    );
  }
  if (stats.size <= 0) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact is empty: ${fileName}`,
    );
  }
  return stats.size;
}

async function computeFileDigests(
  filePath: string,
): Promise<{ sha512: string; sha256: string; size: number }> {
  return await new Promise((resolvePromise, rejectPromise) => {
    const sha512 = createHash("sha512");
    const sha256 = createHash("sha256");
    let size = 0;
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      sha512.update(buffer);
      sha256.update(buffer);
      size += buffer.length;
    });
    stream.on("end", () => {
      resolvePromise({
        sha512: sha512.digest("base64"),
        sha256: sha256.digest("hex"),
        size,
      });
    });
    stream.on("error", rejectPromise);
  });
}

function verifyMagicHeader(
  filePath: string,
  fileName: string,
  expectedMagic: Buffer,
  formatLabel: string,
): void {
  const header = readHeaderBytes(filePath, expectedMagic.length);
  if (header.length < expectedMagic.length || !header.equals(expectedMagic)) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact ${fileName} does not have a valid ${formatLabel} header.`,
    );
  }
}

function verifyGzipBlockmap(
  blockmapPath: string,
  blockmapName: string,
  expectedArchiveSize: number,
): void {
  readRegularNonEmptyFileSize(blockmapPath, blockmapName);
  let decompressed: Buffer;
  try {
    decompressed = gunzipSync(readFileSync(blockmapPath));
  } catch {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} is not valid gzip data.`,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(decompressed.toString("utf8"));
  } catch {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} does not contain valid JSON.`,
    );
  }

  const parsed = blockMapSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} does not match electron-builder blockmap v2 schema.`,
    );
  }

  const primaryFile = parsed.data.files[0];
  if (!primaryFile) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} contains no file entries.`,
    );
  }
  const blockmapTotalSize = primaryFile.sizes.reduce((sum, chunkSize) => sum + chunkSize, 0);
  if (blockmapTotalSize !== expectedArchiveSize) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Blockmap ${blockmapName} total chunk size (${blockmapTotalSize}) does not match archive size (${expectedArchiveSize}).`,
    );
  }
}

function readEmbeddedAppImageBlockMapSize(filePath: string, fileSize: number): number | undefined {
  if (fileSize <= 8) return undefined;
  const fd = openSync(filePath, "r");
  try {
    const trailer = Buffer.alloc(4);
    const trailerBytes = readSync(fd, trailer, 0, 4, fileSize - 4);
    if (trailerBytes !== 4) return undefined;
    const candidateSize = trailer.readUInt32BE(0);
    if (
      candidateSize <= 0 ||
      candidateSize > fileSize - 4 ||
      candidateSize > MAX_EMBEDDED_BLOCKMAP_BYTES
    ) {
      return undefined;
    }
    const compressed = Buffer.alloc(candidateSize);
    const readBytes = readSync(fd, compressed, 0, candidateSize, fileSize - 4 - candidateSize);
    if (readBytes !== candidateSize) return undefined;
    const inflated = inflateRawSync(compressed);
    const parsedJson: unknown = JSON.parse(inflated.toString("utf8"));
    const parsed = blockMapSchema.safeParse(parsedJson);
    if (!parsed.success) return undefined;
    return candidateSize;
  } catch {
    // AppImage fixtures or non-differential images may omit an embedded blockmap trailer.
    return undefined;
  } finally {
    closeSync(fd);
  }
}

function parseChecksumsFile(checksumsPath: string): Map<string, string> {
  if (!existsSync(checksumsPath)) {
    throw new UpdateManifestGenerationError(
      "invalid_options",
      `Checksums file does not exist: ${checksumsPath}`,
    );
  }
  const content = readFileSync(checksumsPath, "utf8");
  const checksums = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const match = SHA256_LINE_RE.exec(line);
    if (!match || !match[1] || !match[2]) {
      throw new UpdateManifestGenerationError(
        "corrupt_artifact",
        `Invalid checksum entry in ${checksumsPath}: ${line}`,
      );
    }
    checksums.set(match[2], match[1].toLowerCase());
  }
  return checksums;
}

function verifyArtifactsDirectoryFilenames(artifactsDir: string, version: string): void {
  if (!existsSync(artifactsDir) || !statSync(artifactsDir).isDirectory()) {
    throw new UpdateManifestGenerationError(
      "invalid_options",
      `Artifacts directory does not exist: ${artifactsDir}`,
    );
  }
  const entries = readdirSync(artifactsDir);
  for (const entry of entries) {
    if (!entry.startsWith("Sigo-")) continue;
    const match = SIGO_ARTIFACT_RE.exec(entry);
    if (!match || match[1] !== version) {
      throw new UpdateManifestGenerationError(
        "filename_mismatch",
        `Artifact ${entry} does not match expected release version ${version}.`,
      );
    }
    const fullPath = join(artifactsDir, entry);
    const stats = statSync(fullPath);
    if (!stats.isFile() || stats.size <= 0) {
      throw new UpdateManifestGenerationError(
        "corrupt_artifact",
        `Release artifact ${entry} must be a non-empty regular file.`,
      );
    }
  }
}

export async function inspectArtifact(
  artifactsDir: string,
  fileName: string,
  expectedMagic: Buffer,
  formatLabel: string,
  expectedChecksums: Map<string, string> | undefined,
  options?: { detectEmbeddedBlockMap?: boolean },
): Promise<GeneratedArtifactDigest> {
  const filePath = join(artifactsDir, fileName);
  const size = readRegularNonEmptyFileSize(filePath, fileName);
  verifyMagicHeader(filePath, fileName, expectedMagic, formatLabel);
  const digests = await computeFileDigests(filePath);
  if (digests.size !== size) {
    throw new UpdateManifestGenerationError(
      "corrupt_artifact",
      `Release artifact ${fileName} changed size during hashing.`,
    );
  }
  const expectedSha256 = expectedChecksums?.get(fileName);
  if (expectedSha256 !== undefined && expectedSha256 !== digests.sha256) {
    throw new UpdateManifestGenerationError(
      "checksum_mismatch",
      `SHA-256 digest mismatch for ${fileName}: expected ${expectedSha256}, got ${digests.sha256}.`,
    );
  }
  const blockMapSize = options?.detectEmbeddedBlockMap
    ? readEmbeddedAppImageBlockMapSize(filePath, digests.size)
    : undefined;
  return {
    fileName,
    sha512: digests.sha512,
    sha256: digests.sha256,
    size: digests.size,
    ...(blockMapSize !== undefined && { blockMapSize }),
  };
}

export { parseChecksumsFile, verifyArtifactsDirectoryFilenames, verifyGzipBlockmap };
