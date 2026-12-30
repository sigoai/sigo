import { Miniflare } from "miniflare";
import { afterAll, expect, it } from "vitest";

import { publishWorkspacePoint, verifiedWorkspacePoint } from "../src/workspace-backup.ts";

const mf = new Miniflare({
  modules: true,
  script: "export default {}",
  r2Buckets: ["files", "points", "source"],
});
afterAll(async () => {
  await mf.dispose();
});
const id = "w1";
const roomId = "document-body:d1";
function capture() {
  return {
    format: 1 as const,
    workspaceId: id,
    bindingId: id,
    phase: "open" as const,
    operationId: null,
    recoveryGeneration: 1,
    taskNumberLimit: 10,
    grantHash: "a".repeat(64),
    version: 1,
    rosterVersion: 1,
    pointId: crypto.randomUUID(),
    capturedAt: Date.now(),
    registry: { name: "Payments", color: "tile-1", createdAt: 1, updatedAt: 1 },
    grants: {
      id,
      key: "A",
      owner: "u1",
      membersCanInvite: false,
      deletedAt: null,
      version: 1,
      rosterVersion: 1,
      members: [{ accountId: "u1", role: "owner" }],
      invitations: [],
      link: null,
      pending: [],
      offers: [],
    },
    tables: [{ name: "ws_tasks", rows: 0 }],
    rooms: [
      {
        roomId,
        state: "open" as const,
        generation: 1,
        schemaVersion: 1,
        snapshotSeq: 0,
        tailSeq: 1,
        tables: [{ name: "collab_update_log", rows: 1 }],
      },
    ],
  };
}
async function fixture() {
  const bucket = async (name: string) => (await mf.getR2Bucket(name)) as unknown as R2Bucket;
  return {
    POINTS: await bucket("points"),
    FILES: await bucket("files"),
    ENVIRONMENT: "staging",
    POINT_SIGNING_KEY: crypto.randomUUID(),
    CLOUD_STORAGE: await bucket("source"),
    EXPLAINER_CONTENT: await bucket("source"),
  };
}
it("reads a signed independent room slice, rejecting mixed scopes and corrupted bytes", async () => {
  const env = await fixture();
  const point = capture();
  const data = new Uint8Array([0, 255, 129]).buffer;
  await publishWorkspacePoint(env, point, async () => [{ seq: 1, data }]);
  const verified = await verifiedWorkspacePoint(env, id, point.pointId);
  expect(await verified.read("collab_update_log", 0, roomId)).toEqual([{ seq: 1, data }]);
  await expect(
    verifiedWorkspacePoint({ ...env, POINT_SIGNING_KEY: crypto.randomUUID() }, id, point.pointId),
  ).rejects.toThrow("Invalid recovery signature");
  await expect(verifiedWorkspacePoint(env, "w2", point.pointId)).rejects.toThrow(
    "Missing recovery point",
  );
  const page = (await env.POINTS.list()).objects.find((o) => o.key.includes("/pages/"));
  if (!page) throw new Error("Missing page");
  await env.POINTS.put(page.key, "[]");
  await expect(verified.read("collab_update_log", 0, roomId)).rejects.toThrow("Incomplete backup");
  await expect(verifiedWorkspacePoint(env, id, point.pointId)).rejects.toThrow("Incomplete backup");
});
it("publishes only with complete independent files and withdraws a point after loss", async () => {
  const env = await fixture();
  const point = { ...capture(), tables: [{ name: "collab_attachment_refs", rows: 1 }], rooms: [] };
  const key = "workspaces/w1/attachments/a";
  const read = async () => [{ attachment_id: "a", r2_key: key }];
  await expect(publishWorkspacePoint(env, point, read)).rejects.toThrow("Missing Workspace file");
  await env.CLOUD_STORAGE.put(key, "abc");
  const saved = await publishWorkspacePoint(env, point, read);
  await env.CLOUD_STORAGE.delete(key);
  expect((await verifiedWorkspacePoint(env, id, point.pointId)).files).toMatchObject([
    { logicalId: "a", byteLength: 3 },
  ]);
  await env.FILES.delete("v1/staging/w1/bytes/" + saved.files[0]?.digest);
  await expect(verifiedWorkspacePoint(env, id, point.pointId)).rejects.toThrow(
    "Invalid backup length",
  );
});

it("alerts after ten minutes and records a release-blocking incident after fifteen", async () => {
  const { refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
  const env = await fixture();
  const created = Date.now() - 600000;
  expect(await refreshCoverage(env, "late", created, async () => null)).toMatchObject({
    state: "alert",
    ready: false,
  });
  expect(await refreshCoverage(env, "late", created - 300000, async () => null)).toMatchObject({
    state: "incident",
    ready: false,
  });
  expect((await env.POINTS.list({ prefix: "v1/staging/late/incidents/" })).objects).toHaveLength(1);
});
it("expires only the old point and keeps the next complete baseline", async () => {
  const { refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
  const env = await fixture();
  const point = {
    ...capture(),
    workspaceId: "w3",
    bindingId: "w3",
    grants: { ...capture().grants, id: "w3" },
    rooms: [],
  };
  const old = crypto.randomUUID();
  const root = "v1/staging/w3/";
  await env.POINTS.put(root + "history/" + (Date.now() - 30 * 86400000) + "/" + old, "1");
  await env.POINTS.put(root + old + "/manifest", "expired");
  const result = await refreshCoverage(env, "w3", Date.now(), () =>
    publishWorkspacePoint(env, point, async () => []),
  );
  expect(result.ready).toBe(true);
  expect(await env.POINTS.head(root + old + "/manifest")).toBeNull();
  expect((await verifiedWorkspacePoint(env, "w3", point.pointId)).tables).toEqual([
    { name: "ws_tasks", rows: 0 },
  ]);
});
it("keeps an intact recovery point when the audit cannot read its storage", async () => {
  const { refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
  const env = await fixture();
  const id = "read-failure";
  const point = {
    ...capture(),
    workspaceId: id,
    bindingId: id,
    grants: { ...capture().grants, id },
  };
  const saved = await publishWorkspacePoint(env, point, async () => [{ seq: 1 }]);
  const root = "v1/staging/" + id + "/";
  const points = env.POINTS;
  const unavailable = {
    ...env,
    POINTS: new Proxy(points, {
      get(target, key) {
        if (key === "get")
          return async (name: string) => {
            if (name.includes("/pages/")) throw new Error("Storage unavailable");
            return target.get(name);
          };
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  await expect(refreshCoverage(unavailable, id, Date.now(), async () => saved)).rejects.toThrow(
    "Workspace backup storage unavailable",
  );
  expect(await points.head(root + point.pointId + "/withdrawn")).toBeNull();
  const restored = await verifiedWorkspacePoint(env, id, point.pointId);
  expect(restored.pointId).toBe(point.pointId);
});

it("excludes private edit keys and permanently withdraws damaged history during a sweep", async () => {
  const { refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
  const env = await fixture();
  const id = "redacted";
  const point = {
    ...capture(),
    workspaceId: id,
    bindingId: id,
    grants: { ...capture().grants, id },
  };
  const room = point.rooms[0];
  if (!room) throw new Error("Missing room");
  room.tables = [{ name: "collab_meta", rows: 1 }];
  const saved = await publishWorkspacePoint(env, point, async () => [
    { key: "document_edit_key", value: "private" },
  ]);
  expect(await saved.read("collab_meta", 0, roomId)).toEqual([
    { key: "document_edit_key", value: null },
  ]);
  await refreshCoverage(env, id, Date.now(), async () => saved);
  const root = "v1/staging/" + id + "/";
  const slice = (await env.POINTS.list({ prefix: root + "pages/" })).objects[0];
  if (!slice) throw new Error("Missing page");
  await env.POINTS.delete(slice.key);
  await refreshCoverage(env, id, Date.now(), async () => null);
  await expect(verifiedWorkspacePoint(env, id, point.pointId)).rejects.toThrow(
    "Recovery point withdrawn",
  );
});

it("stores only changed pages after the daily baseline and starts an independent next day", async () => {
  const env = await fixture();
  const day = 86400000;
  const start = Math.floor(Date.now() / day) * day - day * 2;
  const first = capture();
  const base = {
    ...first,
    workspaceId: "daily",
    bindingId: "daily",
    grants: { ...first.grants, id: "daily" },
  };
  const publish = (at: number, n: number) =>
    publishWorkspacePoint(
      env,
      { ...base, pointId: crypto.randomUUID(), capturedAt: at },
      async () => [{ seq: 1, n }],
    );
  const count = async () =>
    (await env.POINTS.list({ prefix: "v1/staging/daily/" })).objects.filter((o) =>
      o.key.includes("/pages/"),
    ).length;
  const initial = await publish(start, 1);
  await publish(start + 300000, 1);
  expect(await count()).toBe(1);
  await publish(start + 600000, 2);
  expect(await count()).toBe(2);
  await publish(start + day, 2);
  expect(await count()).toBe(3);
  expect(await initial.read("collab_update_log", 0, roomId)).toEqual([{ seq: 1, n: 1 }]);
});
