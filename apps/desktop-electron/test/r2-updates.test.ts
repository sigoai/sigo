import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  createS3R2Transport,
  pauseChannel,
  publishRelease,
  requiredReleaseFiles,
  rollbackChannel,
  runCli,
  type R2GetObjectResult,
  type R2ObjectMetadata,
  type R2PutObjectInput,
  type R2Transport,
} from "../scripts/r2-updates.ts";
import {
  IMMUTABLE_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL,
  MANIFEST_PATH,
  type UpdateManifest,
} from "../src/update-manifest.ts";

interface StoredObject {
  body: Uint8Array;
  cacheControl: string;
  contentType: string;
}

class MemoryR2Transport implements R2Transport {
  readonly objects = new Map<string, StoredObject>();
  readonly operations: Array<{ op: "put" | "head" | "get"; key: string }> = [];
  failOnPutKey?: string;
  failOnHeadKey?: string;
  corruptHeadSizeKey?: string;

  async putObject(input: R2PutObjectInput): Promise<void> {
    this.operations.push({ op: "put", key: input.key });
    if (this.failOnPutKey === input.key) {
      throw new Error(`Simulated put failure for ${input.key}`);
    }
    this.objects.set(input.key, {
      body: new Uint8Array(input.body),
      cacheControl: input.cacheControl,
      contentType: input.contentType,
    });
  }

  async headObject(key: string): Promise<R2ObjectMetadata | undefined> {
    this.operations.push({ op: "head", key });
    if (this.failOnHeadKey === key) {
      throw new Error(`Simulated head failure for ${key}`);
    }
    const stored = this.objects.get(key);
    if (!stored) return undefined;
    return {
      contentLength:
        this.corruptHeadSizeKey === key ? stored.body.byteLength + 1 : stored.body.byteLength,
      cacheControl: stored.cacheControl,
      contentType: stored.contentType,
    };
  }

  async getObject(key: string): Promise<R2GetObjectResult | undefined> {
    this.operations.push({ op: "get", key });
    const stored = this.objects.get(key);
    if (!stored) return undefined;
    return {
      body: new Uint8Array(stored.body),
      contentLength: stored.body.byteLength,
      cacheControl: stored.cacheControl,
      contentType: stored.contentType,
    };
  }
}

function makeManifest(version: string, overrides?: Partial<UpdateManifest>): UpdateManifest {
  const releaseUrl = `https://github.com/sigoai/sigo/releases/tag/desktop-v${version}`;
  return {
    schemaVersion: 1,
    channel: "stable",
    version,
    publishedAt: "2026-12-09T15:00:00Z",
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
    ...overrides,
  };
}

function createStagedRelease(
  root: string,
  version: string,
  manifest = makeManifest(version),
): void {
  const releaseDir = join(root, "releases", `v${version}`);
  mkdirSync(releaseDir, { recursive: true });
  mkdirSync(join(root, "stable"), { recursive: true });

  for (const filename of requiredReleaseFiles(version)) {
    if (filename === "manifest.json") continue;
    writeFileSync(join(releaseDir, filename), `fixture-payload:${version}:${filename}`, "utf8");
  }
  writeFileSync(join(root, MANIFEST_PATH), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

describe("r2-updates publishRelease", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-r2-updates-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("uploads and verifies all immutable release objects before flipping stable/manifest.json with exact Cache-Control headers", async () => {
    const version = "0.2.0";
    createStagedRelease(root, version);
    const transport = new MemoryR2Transport();

    const result = await publishRelease({ transport, dir: root });

    expect(result.version).toBe("0.2.0");
    expect(result.dryRun).toBe(false);
    expect(result.uploadedImmutableKeys).toHaveLength(10);

    const manifestPutIndex = transport.operations.findIndex(
      (entry) => entry.op === "put" && entry.key === MANIFEST_PATH,
    );
    expect(manifestPutIndex).toBeGreaterThan(0);

    const expectedFiles = [
      "latest-mac.yml",
      "latest-linux.yml",
      "latest-linux-arm64.yml",
      "Sigo-0.2.0-mac-arm64.zip",
      "Sigo-0.2.0-mac-arm64.zip.blockmap",
      "Sigo-0.2.0-mac-x64.zip",
      "Sigo-0.2.0-mac-x64.zip.blockmap",
      "Sigo-0.2.0-linux-x64.AppImage",
      "Sigo-0.2.0-linux-arm64.AppImage",
      "manifest.json",
    ];

    for (const file of expectedFiles) {
      const key = `releases/v0.2.0/${file}`;
      const putIndex = transport.operations.findIndex(
        (entry) => entry.op === "put" && entry.key === key,
      );
      const headIndex = transport.operations.findIndex(
        (entry) => entry.op === "head" && entry.key === key,
      );
      expect(putIndex).toBeGreaterThanOrEqual(0);
      expect(headIndex).toBeGreaterThan(putIndex);
      expect(headIndex).toBeLessThan(manifestPutIndex);

      const stored = transport.objects.get(key);
      expect(stored?.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);
    }

    const stableManifest = transport.objects.get(MANIFEST_PATH);
    expect(stableManifest?.cacheControl).toBe(MANIFEST_CACHE_CONTROL);
    expect(stableManifest?.contentType).toBe("application/json; charset=utf-8");
    expect(JSON.parse(new TextDecoder().decode(stableManifest?.body))).toEqual(
      makeManifest(version),
    );
  });

  test("leaves existing stable/manifest.json untouched when a Phase 1 upload fails", async () => {
    const existingManifest = makeManifest("0.1.0");
    const transport = new MemoryR2Transport();
    await transport.putObject({
      key: MANIFEST_PATH,
      body: new TextEncoder().encode(JSON.stringify(existingManifest)),
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });

    createStagedRelease(root, "0.2.0");
    transport.failOnPutKey = "releases/v0.2.0/Sigo-0.2.0-mac-x64.zip";

    await expect(publishRelease({ transport, dir: root })).rejects.toThrow(
      "Simulated put failure for releases/v0.2.0/Sigo-0.2.0-mac-x64.zip",
    );

    const stableAfter = transport.objects.get(MANIFEST_PATH);
    expect(JSON.parse(new TextDecoder().decode(stableAfter?.body))).toEqual(existingManifest);
  });

  test("leaves existing stable/manifest.json untouched when Phase 1 HEAD size verification fails", async () => {
    const existingManifest = makeManifest("0.1.0");
    const transport = new MemoryR2Transport();
    await transport.putObject({
      key: MANIFEST_PATH,
      body: new TextEncoder().encode(JSON.stringify(existingManifest)),
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });

    createStagedRelease(root, "0.2.0");
    transport.corruptHeadSizeKey = "releases/v0.2.0/latest-mac.yml";

    await expect(publishRelease({ transport, dir: root })).rejects.toThrow(
      "object size mismatch for releases/v0.2.0/latest-mac.yml",
    );

    const stableAfter = transport.objects.get(MANIFEST_PATH);
    expect(JSON.parse(new TextDecoder().decode(stableAfter?.body))).toEqual(existingManifest);
  });

  test("rejects missing local artifact before making any R2 upload", async () => {
    createStagedRelease(root, "0.2.0");
    rmSync(join(root, "releases", "v0.2.0", "Sigo-0.2.0-linux-arm64.AppImage"));
    const transport = new MemoryR2Transport();

    await expect(publishRelease({ transport, dir: root })).rejects.toThrow(
      "Missing required release artifact",
    );
    expect(transport.operations).toHaveLength(0);
  });

  test("is idempotent when run repeatedly for the same version", async () => {
    createStagedRelease(root, "0.2.0");
    const transport = new MemoryR2Transport();

    await publishRelease({ transport, dir: root });
    const firstSnapshot = new Map(
      Array.from(transport.objects.entries(), ([key, value]) => [
        key,
        {
          text: new TextDecoder().decode(value.body),
          cacheControl: value.cacheControl,
          contentType: value.contentType,
        },
      ]),
    );

    await publishRelease({ transport, dir: root });
    const secondSnapshot = new Map(
      Array.from(transport.objects.entries(), ([key, value]) => [
        key,
        {
          text: new TextDecoder().decode(value.body),
          cacheControl: value.cacheControl,
          contentType: value.contentType,
        },
      ]),
    );

    expect(secondSnapshot).toEqual(firstSnapshot);
  });

  test("supports dry-run without writing to R2 and accepts flat release directories", async () => {
    const version = "0.3.0";
    const flatDir = join(root, "flat-v0.3.0");
    mkdirSync(flatDir, { recursive: true });
    for (const filename of requiredReleaseFiles(version)) {
      if (filename === "manifest.json") continue;
      writeFileSync(join(flatDir, filename), `flat:${filename}`, "utf8");
    }
    const manifestPath = join(root, "custom-manifest.json");
    writeFileSync(manifestPath, `${JSON.stringify(makeManifest(version), null, 2)}\n`, "utf8");

    const transport = new MemoryR2Transport();
    const result = await publishRelease({
      transport,
      dir: flatDir,
      manifestPath,
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.version).toBe("0.3.0");
    expect(result.uploadedImmutableKeys).toHaveLength(10);
    expect(transport.operations).toHaveLength(0);
    expect(transport.objects.size).toBe(0);
  });
});

describe("r2-updates pauseChannel", () => {
  test("sets paused to true while preserving all metadata and 60s Cache-Control", async () => {
    const current = makeManifest("0.2.0", { minimumVersion: "0.1.5" });
    const transport = new MemoryR2Transport();
    await transport.putObject({
      key: MANIFEST_PATH,
      body: new TextEncoder().encode(JSON.stringify(current)),
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });

    const result = await pauseChannel({ transport });

    expect(result.dryRun).toBe(false);
    expect(result.manifest).toEqual({ ...current, paused: true });
    const stored = transport.objects.get(MANIFEST_PATH);
    expect(stored?.cacheControl).toBe(MANIFEST_CACHE_CONTROL);
    expect(stored?.contentType).toBe("application/json; charset=utf-8");
    expect(JSON.parse(new TextDecoder().decode(stored?.body))).toEqual({
      ...current,
      paused: true,
    });
  });

  test("supports dry-run without writing stable/manifest.json", async () => {
    const current = makeManifest("0.2.0");
    const transport = new MemoryR2Transport();
    await transport.putObject({
      key: MANIFEST_PATH,
      body: new TextEncoder().encode(JSON.stringify(current)),
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });

    const result = await pauseChannel({ transport, dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.manifest.paused).toBe(true);
    const stored = transport.objects.get(MANIFEST_PATH);
    expect(JSON.parse(new TextDecoder().decode(stored?.body))).toEqual(current);
  });

  test("fails closed when stable/manifest.json is missing or invalid", async () => {
    const transport = new MemoryR2Transport();
    await expect(pauseChannel({ transport })).rejects.toThrow("Manifest not found");

    await transport.putObject({
      key: MANIFEST_PATH,
      body: new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, broken: true })),
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });
    await expect(pauseChannel({ transport })).rejects.toThrow("Invalid update manifest");
  });
});

describe("r2-updates rollbackChannel", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-r2-rollback-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("switches stable/manifest.json back to a complete historical release with paused=false and 60s Cache-Control", async () => {
    const transport = new MemoryR2Transport();
    const v1Dir = join(root, "v1");
    const v2Dir = join(root, "v2");
    createStagedRelease(v1Dir, "0.1.0", makeManifest("0.1.0", { paused: true }));
    createStagedRelease(v2Dir, "0.2.0");

    await publishRelease({ transport, dir: v1Dir });
    await publishRelease({ transport, dir: v2Dir });
    await pauseChannel({ transport });

    const result = await rollbackChannel({ transport, version: "0.1.0" });

    expect(result.dryRun).toBe(false);
    expect(result.version).toBe("0.1.0");
    expect(result.verifiedKeys).toHaveLength(10);
    expect(result.manifest).toEqual(makeManifest("0.1.0", { paused: false }));

    const stable = transport.objects.get(MANIFEST_PATH);
    expect(stable?.cacheControl).toBe(MANIFEST_CACHE_CONTROL);
    expect(stable?.contentType).toBe("application/json; charset=utf-8");
    expect(JSON.parse(new TextDecoder().decode(stable?.body))).toEqual(
      makeManifest("0.1.0", { paused: false }),
    );
  });

  test("rejects rollback when any required historical artifact is missing or empty without modifying stable/manifest.json", async () => {
    const transport = new MemoryR2Transport();
    const v1Dir = join(root, "v1");
    const v2Dir = join(root, "v2");
    createStagedRelease(v1Dir, "0.1.0");
    createStagedRelease(v2Dir, "0.2.0");

    await publishRelease({ transport, dir: v1Dir });
    await publishRelease({ transport, dir: v2Dir });

    transport.objects.delete("releases/v0.1.0/Sigo-0.1.0-mac-arm64.zip.blockmap");

    await expect(rollbackChannel({ transport, version: "0.1.0" })).rejects.toThrow(
      "Missing or empty release objects for rollback to 0.1.0: releases/v0.1.0/Sigo-0.1.0-mac-arm64.zip.blockmap",
    );

    const stable = transport.objects.get(MANIFEST_PATH);
    expect(JSON.parse(new TextDecoder().decode(stable?.body))).toEqual(makeManifest("0.2.0"));
  });

  test("rejects invalid semver and mismatched historical manifest version", async () => {
    const transport = new MemoryR2Transport();
    await expect(rollbackChannel({ transport, version: "v0.1.0" })).rejects.toThrow(
      "Invalid rollback version",
    );
    await expect(rollbackChannel({ transport, version: "0.0.0" })).rejects.toThrow(
      "Invalid rollback version",
    );

    const v1Dir = join(root, "v1");
    createStagedRelease(v1Dir, "0.1.0");
    await publishRelease({ transport, dir: v1Dir });

    // Corrupt releases/v0.1.0/manifest.json so its version disagrees with the directory.
    await transport.putObject({
      key: "releases/v0.1.0/manifest.json",
      body: new TextEncoder().encode(JSON.stringify(makeManifest("0.9.9"))),
      cacheControl: IMMUTABLE_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });

    await expect(rollbackChannel({ transport, version: "0.1.0" })).rejects.toThrow(
      "does not match requested rollback version 0.1.0",
    );
  });

  test("supports dry-run by verifying all objects without mutating stable/manifest.json", async () => {
    const transport = new MemoryR2Transport();
    const v1Dir = join(root, "v1");
    const v2Dir = join(root, "v2");
    createStagedRelease(v1Dir, "0.1.0");
    createStagedRelease(v2Dir, "0.2.0");

    await publishRelease({ transport, dir: v1Dir });
    await publishRelease({ transport, dir: v2Dir });

    const result = await rollbackChannel({ transport, version: "0.1.0", dryRun: true });

    expect(result.dryRun).toBe(true);
    expect(result.version).toBe("0.1.0");
    expect(result.verifiedKeys).toHaveLength(10);
    const stable = transport.objects.get(MANIFEST_PATH);
    expect(JSON.parse(new TextDecoder().decode(stable?.body))).toEqual(makeManifest("0.2.0"));
  });
});

describe("r2-updates createS3R2Transport", () => {
  test("signs PUT, HEAD, and GET requests with AWS SigV4, Cache-Control, and optional session token", async () => {
    const requests: Array<{ url: string; method: string; headers: Headers; body?: Uint8Array }> =
      [];
    const payload = new TextEncoder().encode('{"ok":true}\n');

    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = init?.body instanceof Uint8Array ? new Uint8Array(init.body) : undefined;
      requests.push({ url, method, headers, ...(body && { body }) });

      if (method === "PUT") {
        return new Response(null, { status: 200 });
      }
      if (method === "HEAD" && url.endsWith("/stable/manifest.json")) {
        if (headers.get("accept-encoding") !== "identity") {
          return new Response(null, { headers: { "content-encoding": "gzip" } });
        }
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": String(payload.byteLength),
            "cache-control": MANIFEST_CACHE_CONTROL,
            "content-type": "application/json; charset=utf-8",
            etag: '"abc123"',
          },
        });
      }
      if (method === "HEAD") {
        return new Response(null, { status: 404 });
      }
      if (method === "GET" && url.endsWith("/stable/manifest.json")) {
        return new Response(payload, {
          status: 200,
          headers: {
            "content-length": String(payload.byteLength),
            "cache-control": MANIFEST_CACHE_CONTROL,
            "content-type": "application/json; charset=utf-8",
          },
        });
      }
      return new Response(null, { status: 404 });
    };

    const transport = createS3R2Transport({
      accountId: "acct123",
      bucket: "sigo-desktop-updates",
      accessKeyId: "AKIA_TEST_KEY",
      secretAccessKey: "SECRET_TEST_VALUE",
      sessionToken: "SESSION_TEST_TOKEN",
      fetchImpl: mockFetch,
      now: () => new Date("2026-12-09T15:30:00Z"),
    });

    await transport.putObject({
      key: MANIFEST_PATH,
      body: payload,
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
    });

    const headFound = await transport.headObject(MANIFEST_PATH);
    const headMissing = await transport.headObject("releases/v9.9.9/manifest.json");
    const fetched = await transport.getObject(MANIFEST_PATH);

    expect(requests).toHaveLength(4);
    const putReq = requests[0];
    expect(putReq?.url).toBe(
      "https://acct123.r2.cloudflarestorage.com/sigo-desktop-updates/stable/manifest.json",
    );
    expect(putReq?.method).toBe("PUT");
    expect(putReq?.headers.get("cache-control")).toBe(MANIFEST_CACHE_CONTROL);
    expect(putReq?.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(putReq?.headers.get("x-amz-date")).toBe("20261209T153000Z");
    expect(putReq?.headers.get("x-amz-security-token")).toBe("SESSION_TEST_TOKEN");
    expect(putReq?.headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\/20261209\/auto\/s3\/aws4_request, SignedHeaders=.*cache-control.*content-type.*host.*x-amz-content-sha256.*x-amz-date.*x-amz-security-token, Signature=[0-9a-f]{64}$/,
    );

    expect(headFound).toEqual({
      contentLength: payload.byteLength,
      cacheControl: MANIFEST_CACHE_CONTROL,
      contentType: "application/json; charset=utf-8",
      etag: '"abc123"',
    });
    expect(headMissing).toBeUndefined();
    expect(fetched?.contentLength).toBe(payload.byteLength);
    expect(new TextDecoder().decode(fetched?.body)).toBe('{"ok":true}\n');
  });

  test.each([null, "", "1e3", "9007199254740992"])(
    "rejects unverifiable HEAD content length %s",
    async (contentLength) => {
      const transport = createS3R2Transport({
        accountId: "acct123",
        bucket: "sigo-desktop-updates",
        accessKeyId: "AKIA_TEST_KEY",
        secretAccessKey: "SECRET_TEST_VALUE",
        fetchImpl: async () =>
          new Response(null, {
            headers: contentLength === null ? {} : { "content-length": contentLength },
          }),
      });

      await expect(transport.headObject(MANIFEST_PATH)).rejects.toThrow(
        "R2 HEAD returned missing or invalid Content-Length for stable/manifest.json.",
      );
    },
  );

  test("redacts credentials from HTTP failure errors", async () => {
    const transport = createS3R2Transport({
      accountId: "acct123",
      bucket: "sigo-desktop-updates",
      accessKeyId: "AKIA_SUPER_SECRET_ID",
      secretAccessKey: "SUPER_SECRET_KEY_VALUE",
      sessionToken: "SUPER_SECRET_SESSION",
      fetchImpl: async () => new Response("Forbidden", { status: 403 }),
    });

    let caught: unknown;
    try {
      await transport.putObject({
        key: MANIFEST_PATH,
        body: new Uint8Array([1, 2, 3]),
        cacheControl: MANIFEST_CACHE_CONTROL,
        contentType: "application/json; charset=utf-8",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("403");
    expect(message).toContain(MANIFEST_PATH);
    expect(message).not.toContain("AKIA_SUPER_SECRET_ID");
    expect(message).not.toContain("SUPER_SECRET_KEY_VALUE");
    expect(message).not.toContain("SUPER_SECRET_SESSION");
  });
});

describe("r2-updates runCli", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-r2-cli-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("supports publish --dry-run without R2 credentials and routes publish, pause, rollback commands", async () => {
    createStagedRelease(root, "0.2.0");
    const stdout: string[] = [];
    const stderr: string[] = [];

    const dryExit = await runCli(
      ["publish", "--dir", root, "--dry-run"],
      {},
      {
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      },
    );
    expect(dryExit).toBe(0);
    expect(stderr).toHaveLength(0);
    expect(JSON.parse(stdout.join("\n"))).toMatchObject({
      command: "publish",
      version: "0.2.0",
      dryRun: true,
    });

    const transport = new MemoryR2Transport();
    const out2: string[] = [];
    const pubExit = await runCli(
      ["publish", "--dir", root],
      {},
      {
        transport,
        stdout: (line) => out2.push(line),
        stderr: (line) => stderr.push(line),
      },
    );
    expect(pubExit).toBe(0);

    const pauseOut: string[] = [];
    const pauseExit = await runCli(
      ["pause"],
      {},
      {
        transport,
        stdout: (line) => pauseOut.push(line),
        stderr: (line) => stderr.push(line),
      },
    );
    expect(pauseExit).toBe(0);
    expect(JSON.parse(pauseOut.join("\n"))).toMatchObject({
      command: "pause",
      dryRun: false,
      paused: true,
    });

    const rbOut: string[] = [];
    const rbExit = await runCli(
      ["rollback", "0.2.0"],
      {},
      {
        transport,
        stdout: (line) => rbOut.push(line),
        stderr: (line) => stderr.push(line),
      },
    );
    expect(rbExit).toBe(0);
    expect(JSON.parse(rbOut.join("\n"))).toMatchObject({
      command: "rollback",
      version: "0.2.0",
      dryRun: false,
      paused: false,
    });
  });

  test("returns non-zero exit code on invalid arguments", async () => {
    const stderr: string[] = [];
    const code = await runCli(
      ["unknown-cmd"],
      {},
      {
        stdout: () => undefined,
        stderr: (line) => stderr.push(line),
      },
    );
    expect(code).toBe(1);
    expect(stderr.join("\n")).toContain("Unknown command");
  });
});
