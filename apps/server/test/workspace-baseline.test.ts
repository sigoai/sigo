import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { verifyBaseline } from "../scripts/verify-workspace-baseline.ts";
import { readGrants } from "../src/workspace-grant-state.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { existingWorkspace, setup } from "./workspace-operator-helpers.ts";

it("binds machine verification to one historical export and one initial grant journal", async () => {
  const fixture = await setup();
  const { svc, db, keys, worker, operator, input } = fixture;
  const root = mkdtempSync(join(tmpdir(), "sigo-enrollment-"));
  try {
    const { id, request, grantDigest } = await existingWorkspace(fixture);
    const verifier = generateKeyPairSync("ed25519");
    const candidate = "a".repeat(40);
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const write = (name: string, value: string) => {
      writeFileSync(join(root, name), value, { mode: 0o600 });
      return hash(value);
    };
    writeFileSync(
      join(root, "verifier.pem"),
      verifier.privateKey.export({ format: "pem", type: "pkcs8" }),
      { mode: 0o600 },
    );
    const exported = {
      environment: request.environment,
      workspaceId: id,
      grantDigest: write("grants.json", JSON.stringify(await readGrants(db, id))),
      registry: write("registry.sql", "registry fixture"),
      objects: write("objects.tar", "objects fixture"),
      files: write("files.tar", "files fixture"),
    };
    expect(exported.grantDigest).toBe(grantDigest);
    const restore = write(
      "restore.json",
      JSON.stringify({ ...exported, candidate, result: "verified" }),
    );
    const exportDigest = write(
      "manifest.json",
      JSON.stringify({ ...exported, version: 1, restore }),
    );
    const policy = {
      environment: request.environment,
      workspaceId: id,
      candidate,
      exportDigest,
      operator: request.operator,
      operatorKey: operator.publicKey.export({ format: "jwk" }).x,
      verifier: "verifier",
      verifierKey: verifier.publicKey.export({ format: "jwk" }).x,
      incidentId: request.incidentId,
      operationId: request.operationId,
      expiresAt: request.expiresAt,
    };
    write("policy.json", JSON.stringify(policy));
    const action = {
      ...request,
      approver: "verifier",
      action: "verified-baseline",
      grantDigest,
      candidate,
      exportDigest,
    };
    const signed = (data: unknown) => {
      const statement = JSON.stringify(data);
      return {
        statement,
        signature: sign(null, Buffer.from(statement), operator.privateKey).toString("base64"),
      };
    };
    const submit = async (body: unknown) =>
      (
        await worker.fetch("https://operator.internal/operate", {
          method: "POST",
          body: JSON.stringify(body),
        })
      ).status;
    const valid = signed(action);
    for (const change of [
      { action: "baseline" },
      { environment: "production" },
      { workspaceId: input.workspaceId },
      { incidentId: crypto.randomUUID() },
      { operationId: crypto.randomUUID() },
      { candidate: "b".repeat(40) },
      { exportDigest: "0".repeat(64) },
      { grantDigest: "0".repeat(64) },
      { expiresAt: request.issuedAt },
    ]) {
      await expect(verifyBaseline(signed({ ...action, ...change }), root)).rejects.toThrow(
        /Invalid scope|Enrollment outside|Export does not match|Invalid input/u,
      );
    }
    await expect(verifyBaseline({ ...valid, signature: "AAAA" }, root)).rejects.toThrow(
      "Invalid operator signature",
    );
    await expect(verifyBaseline(valid, root, () => request.expiresAt)).rejects.toThrow(
      "Invalid scope",
    );
    const times = [request.issuedAt, request.expiresAt];
    await expect(
      verifyBaseline(valid, root, () => times.shift() ?? request.expiresAt),
    ).rejects.toThrow("Invalid scope");
    write("files.tar", "changed");
    await expect(verifyBaseline(valid, root)).rejects.toThrow("Export component changed");
    write("files.tar", "files fixture");
    const { registration, envelope } = await verifyBaseline(valid, root);
    const key = "local/" + id + "/verifier";
    expect(await submit(envelope)).toBe(403);
    await keys.put(key, JSON.stringify(registration));
    expect(await submit(valid)).toBe(403);
    expect(await submit({ ...envelope, approval: "AAAA" })).toBe(403);
    expect(await submit({ ...envelope, statement: envelope.statement + " " })).toBe(403);
    const cosign = (data: unknown) => {
      const body = signed(data);
      return {
        ...body,
        approval: sign(null, Buffer.from(body.statement), verifier.privateKey).toString("base64"),
      };
    };
    for (const change of [
      { candidate: "b".repeat(40) },
      { environment: "production" },
      { expiresAt: Date.now() - 1 },
    ]) {
      const wrong = cosign({ ...action, ...change });
      await keys.put(
        key,
        JSON.stringify({ ...registration, statementDigest: hash(wrong.statement) }),
      );
      expect(await submit(wrong)).toBe(403);
    }
    await keys.put(key, JSON.stringify(registration));
    await db.prepare("UPDATE workspaces SET roster_version=2 WHERE id=?").bind(id).run();
    expect(await submit(envelope)).toBe(403);
    expect(await grantRpc(db, id, "current")).toBe("false");
    await db.prepare("UPDATE workspaces SET roster_version=1 WHERE id=?").bind(id).run();
    expect(await submit(envelope)).toBe(200);
    expect(await submit(envelope)).toBe(200);
    expect(await grantRpc(db, id, "current")).toBe("true");
    expect(JSON.parse(await grantRpc(db, id, "evidence"))).toMatchObject({
      sequence: 2,
      operation: "verified-baseline",
    });
    const other = cosign({ ...action, operationId: crypto.randomUUID() });
    await keys.put(
      key,
      JSON.stringify({ ...registration, statementDigest: hash(other.statement) }),
    );
    expect(await submit(other)).toBe(403);
    await keys.delete(key);
    expect(await submit(envelope)).toBe(403);
    const liveKey = "local/" + input.workspaceId + "/verifier";
    for (const change of [
      { action: "switch" },
      { action: "undo" },
      { action: "reselect" },
      { action: "file", key: "file" },
      { action: "view", table: "tasks", offset: 0 },
    ]) {
      const attempt = cosign({
        ...input,
        ...change,
        approver: "verifier",
        step: undefined,
        ...(!["file", "view"].includes(change.action) && { step: "freeze" }),
      });
      await keys.put(
        liveKey,
        JSON.stringify({ ...registration, statementDigest: hash(attempt.statement) }),
      );
      expect(await submit(attempt)).toBe(403);
    }
    expect((await fixture.status()).route.phase).toBe("open");
  } finally {
    rmSync(root, { recursive: true, force: true });
    await svc.dispose();
  }
});
