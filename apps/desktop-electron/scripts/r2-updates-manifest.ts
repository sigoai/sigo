import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  MANIFEST_PATH,
  updateManifestSchema,
  type UpdateManifest,
} from "../src/update-manifest.ts";
import type { R2Transport } from "./r2-s3-transport.ts";

export function contentTypeForKey(key: string): string {
  if (key.endsWith(".json")) return "application/json; charset=utf-8";
  if (key.endsWith(".yml") || key.endsWith(".yaml")) return "text/yaml; charset=utf-8";
  if (key.endsWith(".zip")) return "application/zip";
  if (key.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

export function serializeManifest(manifest: UpdateManifest): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
}

export function parseManifestJson(raw: string, sourceLabel: string): UpdateManifest {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Failed to parse JSON manifest at ${sourceLabel}: ${error instanceof Error ? error.message : "unknown parse error"}`,
      { cause: error },
    );
  }
  const parsed = updateManifestSchema.safeParse(json);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid update manifest at ${sourceLabel}: ${details}`);
  }
  return parsed.data;
}

export function resolveLocalPublishSources(
  dir: string,
  explicitManifestPath?: string,
): { manifest: UpdateManifest; releaseDir: string } {
  const stagedManifestPath = join(dir, MANIFEST_PATH);
  const manifestPath =
    explicitManifestPath ??
    (existsSync(stagedManifestPath) ? stagedManifestPath : join(dir, "manifest.json"));

  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest file not found: ${manifestPath}`);
  }

  const manifest = parseManifestJson(readFileSync(manifestPath, "utf8"), manifestPath);
  const stagedReleaseDir = join(dir, "releases", `v${manifest.version}`);
  const releaseDir = existsSync(stagedReleaseDir) ? stagedReleaseDir : dir;
  return { manifest, releaseDir };
}

export async function verifyUploadedObject(
  transport: R2Transport,
  key: string,
  expectedLength: number,
): Promise<void> {
  const meta = await transport.headObject(key);
  if (!meta) {
    throw new Error(`Verification failed: uploaded object is missing (${key}).`);
  }
  if (meta.contentLength !== expectedLength) {
    throw new Error(
      `Verification failed: object size mismatch for ${key} (expected ${expectedLength}, got ${meta.contentLength}).`,
    );
  }
}
