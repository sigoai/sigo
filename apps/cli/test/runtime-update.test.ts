import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "vitest";

import { rehearseStoreMigrationsOnCopy } from "../src/runtime-migration-rehearsal.ts";
import { selectedRuntime } from "../src/runtime-store.ts";
import { installRuntimeRelease } from "../src/runtime-update.ts";

test("installs only a verified runtime and restores current when live promotion fails", async () => {
  const home = await mkdtemp(join(tmpdir(), "sigo-update-test-"));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "jwk" }).x;
  assert(key);
  const platform = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  let version = "1.0.0";
  let artifact = Buffer.from("#!/bin/sh\nexit 0\n");
  let digest = createHash("sha256").update(artifact).digest("hex");
  let corruptSignature = false;
  const server = createServer((request, response) => {
    if (request.url === "/cli/latest.json") {
      const payload = Buffer.from(
        JSON.stringify({
          version,
          artifacts: [{ platform, arch, bytes: artifact.length, sha256: digest }],
        }),
      );
      const signed = sign(null, payload, privateKey);
      if (corruptSignature) signed.fill(0);
      response.end(
        JSON.stringify({
          payload: payload.toString("base64url"),
          signature: signed.toString("base64url"),
        }),
      );
    } else if (request.url === `/cli/releases/${version}/sigo-${platform}-${arch}`) {
      response.end(artifact);
    } else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const current = join(home, ".sigo", "runtime", "current");
  const install = (confirm?: (version: string) => Promise<void>) =>
    installRuntimeRelease({
      home,
      key,
      origin: new URL(`http://127.0.0.1:${address.port}`),
      verifyPlatform: async () => undefined,
      ...(confirm && { confirm }),
    });

  try {
    await expect(install()).resolves.toEqual({ version: "1.0.0", changed: true, active: false });
    expect(await readFile(join(current, "sigo"))).toEqual(artifact);
    const previous = await readlink(current);
    version = "1.1.0";
    artifact = Buffer.from("#!/bin/sh\nexit 1\n");
    corruptSignature = true;
    await expect(install()).rejects.toThrow(/signature/);
    corruptSignature = false;
    await expect(install()).rejects.toThrow(/digest/);
    expect(await readlink(current)).toBe(previous);

    digest = createHash("sha256").update(artifact).digest("hex");
    await expect(
      install(async () => {
        expect(await readlink(current)).toBe(previous);
        expect(await selectedRuntime(home)).toMatch(/versions\/1\.1\.0\/sigo$/);
        throw new Error("Candidate refused.");
      }),
    ).rejects.toThrow("Candidate refused.");
    expect(await selectedRuntime(home)).toMatch(/versions\/1\.0\.0\/sigo$/);
    expect(await readlink(current)).toBe(previous);
    const directory = join(home, ".sigo", "runtime");
    const abandoned = join(directory, ".update-Abandoned");
    await mkdir(abandoned);
    const orphan = new DatabaseSync(join(abandoned, "owner.lock"));
    orphan.exec("BEGIN IMMEDIATE");
    orphan.close();
    await symlink(join(directory, "versions", version), join(abandoned, "candidate"));
    await symlink(".update-Abandoned", join(directory, "pending"));
    expect(await selectedRuntime(home)).toMatch(/versions\/1\.0\.0\/sigo$/);

    let first = () => {};
    let finish = () => {};
    const started = new Promise<void>((resolve) => {
      first = resolve;
    });
    const verified = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const earlier = install(async () => {
      first();
      await verified;
    });
    await started;
    version = "1.2.0";
    const later = install();
    finish();
    await expect(earlier).resolves.toEqual({ version: "1.1.0", changed: true, active: true });
    await expect(later).resolves.toEqual({ version: "1.2.0", changed: true, active: false });
    await expect(lstat(abandoned)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readlink(current)).toBe(join("versions", "1.2.0"));
    expect(await readFile(join(current, "sigo"))).toEqual(artifact);
    version = "1.0.0";
    await expect(install()).rejects.toThrow(/older/);
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("rehearses store migrations on a copy with >2s progress reporting and rolls back failed full-restart candidates", async () => {
  const home = await mkdtemp(join(tmpdir(), "sigo-upgrade-rehearsal-"));
  const stateDir = join(home, "state");
  await mkdir(stateDir, { recursive: true, mode: 0o700 });

  // Seed persisted Computer identity, Trusted devices, settings, and pending Workspace outbox writes.
  {
    using envDb = new DatabaseSync(join(stateDir, "environment.sqlite"));
    envDb.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE identity (id TEXT PRIMARY KEY); INSERT INTO identity VALUES ('env-770');",
    );
    using accessDb = new DatabaseSync(join(stateDir, "access.sqlite"));
    accessDb.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE devices (id TEXT PRIMARY KEY); INSERT INTO devices VALUES ('dev-trusted-1');",
    );
    using replicaDb = new DatabaseSync(join(stateDir, "workspace-replica.sqlite"));
    replicaDb.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE outbox (id TEXT PRIMARY KEY, status TEXT); INSERT INTO outbox VALUES ('mut-1', 'pending');",
    );
  }
  await writeFile(
    join(stateDir, "account-link.json"),
    JSON.stringify({ service: "https://sigo.test" }),
    { mode: 0o600 },
  );

  // 1. Rehearsal copies stores, verifies integrity, times migration separately, and emits progress if > 2000 ms.
  let clockMs = 10_000;
  const progressMessages: string[] = [];
  const rehearsal = await rehearseStoreMigrationsOnCopy({
    stateDirectory: stateDir,
    now: () => clockMs,
    progressThresholdMs: 2_000,
    onProgress: (message) => progressMessages.push(message),
    runCandidateMigration: async (copyDir) => {
      clockMs += 2_350;
      using copyReplica = new DatabaseSync(join(copyDir, "workspace-replica.sqlite"));
      const pending = copyReplica
        .prepare("SELECT count(*) AS count FROM outbox WHERE status = 'pending'")
        .get() as { count: number };
      expect(pending.count).toBe(1);
    },
  });
  expect(rehearsal.durationMs).toBe(2_350);
  expect(rehearsal.checkedStores).toEqual(
    expect.arrayContaining(["environment.sqlite", "access.sqlite", "workspace-replica.sqlite"]),
  );
  expect(progressMessages.some((msg) => msg.includes("2."))).toBe(true);

  // 2. Full-restart candidate activation rolls current back to previous version and restarts previous on failure.
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "jwk" }).x;
  assert(key);
  const platform = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  let version = "1.0.0";
  let artifact = Buffer.from("#!/bin/sh\necho v1\n");
  let digest = createHash("sha256").update(artifact).digest("hex");
  const server = createServer((request, response) => {
    if (request.url === "/cli/latest.json") {
      const payload = Buffer.from(
        JSON.stringify({
          version,
          artifacts: [{ platform, arch, bytes: artifact.length, sha256: digest }],
        }),
      );
      const signed = sign(null, payload, privateKey);
      response.end(
        JSON.stringify({
          payload: payload.toString("base64url"),
          signature: signed.toString("base64url"),
        }),
      );
    } else if (request.url === `/cli/releases/${version}/sigo-${platform}-${arch}`) {
      response.end(artifact);
    } else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const current = join(home, ".sigo", "runtime", "current");

  try {
    // Install initial 1.0.0 release.
    await installRuntimeRelease({
      home,
      key,
      origin: new URL(`http://127.0.0.1:${address.port}`),
      verifyPlatform: async () => undefined,
    });
    expect(await readlink(current)).toBe(join("versions", "1.0.0"));

    // Attempt full-restart upgrade to 1.1.0 whose candidate fails to activate -> must roll back to 1.0.0 and restart 1.0.0.
    version = "1.1.0";
    artifact = Buffer.from("#!/bin/sh\nexit 1\n");
    digest = createHash("sha256").update(artifact).digest("hex");
    const restartedVersions: string[] = [];
    await expect(
      installRuntimeRelease({
        home,
        key,
        origin: new URL(`http://127.0.0.1:${address.port}`),
        verifyPlatform: async () => undefined,
        rehearse: async () => ({ durationMs: 120, checkedStores: ["access.sqlite"] }),
        restartAndConfirm: async (expectedVersion) => {
          const selected = await readlink(current);
          restartedVersions.push(`${expectedVersion}:${selected}`);
          if (expectedVersion === "1.1.0") {
            throw new Error("Candidate daemon exited before serving.");
          }
        },
      }),
    ).rejects.toThrow("Candidate daemon exited before serving.");

    // Automatic rollback restored current -> 1.0.0 and restarted 1.0.0!
    expect(await readlink(current)).toBe(join("versions", "1.0.0"));
    expect(restartedVersions).toEqual([
      `1.1.0:${join("versions", "1.1.0")}`,
      `1.0.0:${join("versions", "1.0.0")}`,
    ]);

    // Now simulate a healthy 1.2.0 full-restart upgrade -> switches current, confirms new PID, preserves all state.
    version = "1.2.0";
    artifact = Buffer.from("#!/bin/sh\necho v1.2\n");
    digest = createHash("sha256").update(artifact).digest("hex");
    const upgraded = await installRuntimeRelease({
      home,
      key,
      origin: new URL(`http://127.0.0.1:${address.port}`),
      verifyPlatform: async () => undefined,
      rehearse: async () => ({ durationMs: 45, checkedStores: ["access.sqlite"] }),
      restartAndConfirm: async (expectedVersion) => {
        expect(await readlink(current)).toBe(join("versions", expectedVersion));
      },
    });
    expect(upgraded).toEqual({
      version: "1.2.0",
      changed: true,
      active: true,
      migrationDurationMs: 45,
    });
    expect(await readlink(current)).toBe(join("versions", "1.2.0"));

    // Verify original state directory stores were never mutated or lost.
    using liveReplica = new DatabaseSync(join(stateDir, "workspace-replica.sqlite"));
    const pendingRow = liveReplica
      .prepare("SELECT id, status FROM outbox WHERE id = 'mut-1'")
      .get();
    expect(pendingRow).toEqual({ id: "mut-1", status: "pending" });
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
