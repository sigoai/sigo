import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "vitest";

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
