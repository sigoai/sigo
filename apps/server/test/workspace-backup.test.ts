import { createHmac } from "node:crypto";

import { Miniflare } from "miniflare";
import { afterAll, expect, it } from "vitest";

import { publishWorkspacePoint, verifiedWorkspacePoint } from "../src/workspace-backup.ts";
import { takeSlice } from "../src/workspace-store-capture.ts";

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
it("retries transient R2 failures on one page and still verifies the signed point", async () => {
  const env = await fixture();
  const point = { ...capture(), workspaceId: "retry", bindingId: "retry" };
  point.grants.id = point.workspaceId;
  const failed = new Set<string>();
  const points = new Proxy(env.POINTS, {
    get(target, method) {
      if (method === "put" || method === "get") {
        return (key: string, ...args: unknown[]) => {
          if (key.includes("/pages/") && !failed.has(method)) {
            failed.add(method);
            throw new Error(
              method + ": We encountered an internal error. Please try again. (10001)",
            );
          }
          return Reflect.apply(target[method], target, [key, ...args]);
        };
      }
      const value: unknown = Reflect.get(target, method, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const verified = await publishWorkspacePoint({ ...env, POINTS: points }, point, async () => [
    { seq: 1 },
  ]);
  expect(failed).toEqual(new Set(["put", "get"]));
  expect(await verified.read("collab_update_log", 0, roomId)).toEqual([{ seq: 1 }]);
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
  let failed = false;
  const files = new Proxy(env.FILES, {
    get(target, method) {
      if (method === "get") {
        return async (name: string) => {
          if (!failed && name.includes("/refs/")) {
            failed = true;
            throw new Error("get: We encountered an internal error. Please try again. (10001)");
          }
          return target.get(name);
        };
      }
      const value: unknown = Reflect.get(target, method, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const next = await publishWorkspacePoint(
    { ...env, FILES: files },
    { ...point, pointId: crypto.randomUUID() },
    read,
  );
  expect(failed).toBe(true);
  expect(next.files).toEqual(saved.files);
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
  const { auditHistory, refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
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
  await auditHistory(env, "w3");
  expect(await env.POINTS.head(root + old + "/manifest")).toBeNull();
  expect((await verifiedWorkspacePoint(env, "w3", point.pointId)).tables).toEqual([
    { name: "ws_tasks", rows: 0 },
  ]);
});
it("keeps the verified point and audit cursor when history storage is unavailable", async () => {
  const { auditHistory, refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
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
  await refreshCoverage(env, id, Date.now(), async () => saved);
  await expect(auditHistory(unavailable, id)).rejects.toThrow(
    "Workspace backup storage unavailable",
  );
  expect(await (await points.get(root + "status"))?.json()).toEqual({
    pointId: saved.pointId,
    capturedAt: saved.capturedAt,
    cursor: "",
  });
  expect(await points.head(root + point.pointId + "/withdrawn")).toBeNull();
  const restored = await verifiedWorkspacePoint(env, id, point.pointId);
  expect(restored.pointId).toBe(point.pointId);
});

it("excludes private edit keys and permanently withdraws damaged history during a sweep", async () => {
  const { auditHistory, refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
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
  await auditHistory(env, id);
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

const messages = Array.from({ length: 20 }, (_, seq) => ({ seq, body: "x".repeat(300_000) }));
const twenty = () => ({ ...capture(), tables: [{ name: "ws_tasks", rows: 20 }], rooms: [] });

it("fills a page by its text and reads from any row in it", async () => {
  const env = await fixture();
  const point = twenty();
  const published = await publishWorkspacePoint(env, point, async (_name, offset) =>
    takeSlice(messages.slice(offset)),
  );
  // Three rows of 300,000 characters fit in one page, and the twenty rows need seven pages.
  expect(await published.read("ws_tasks", 0)).toEqual(messages.slice(0, 3));
  expect(await published.read("ws_tasks", 19)).toEqual(messages.slice(19));
  expect(await published.read("ws_tasks", 4)).toEqual(messages.slice(4, 6));
  await expect(published.read("ws_tasks", 20)).rejects.toThrow("Unknown recovery slice");
  expect(takeSlice([{ body: "x".repeat(2_000_000) }, { body: "y" }])).toHaveLength(1);
  await expect(publishWorkspacePoint(env, twenty(), async () => [])).rejects.toThrow(
    "Incomplete recovery slice",
  );
});

it("still reads a point whose pages have eight rows and do not say so", async () => {
  const env = await fixture();
  const point = twenty();
  await publishWorkspacePoint(env, point, async (_name, offset) =>
    messages.slice(offset, offset + 8),
  );
  const key = `v1/staging/w1/${point.pointId}/manifest`;
  const saved = (await (await env.POINTS.get(key))!.json()) as { payload: string };
  const manifest = JSON.parse(saved.payload) as { pages: { rows?: number }[] };
  for (const page of manifest.pages) delete page.rows;
  const payload = JSON.stringify(manifest);
  const signature = createHmac("sha256", env.POINT_SIGNING_KEY).update(payload).digest("base64");
  await env.POINTS.put(key, JSON.stringify({ payload, signature }));

  const verified = await verifiedWorkspacePoint(env, id, point.pointId);
  expect(await verified.read("ws_tasks", 8)).toEqual(messages.slice(8, 16));
  expect(await verified.read("ws_tasks", 16)).toEqual(messages.slice(16));
});

it("tries again with more time when a Workspace does not fit in the short pause", async () => {
  const { refreshCoverage } = await import("../src/workspace-backup-scheduler.ts");
  const env = await fixture();
  const limits: number[] = [];
  const result = await refreshCoverage(env, id, Date.now(), async (limit) => {
    limits.push(limit);
    return limits.length === 1
      ? null
      : publishWorkspacePoint(env, { ...capture(), rooms: [] }, async () => []);
  });
  expect(limits).toEqual([1_000, 10_000]);
  expect(result).toMatchObject({ state: "protected", ready: true });
});

it("publishes and checks several rooms at once and keeps the pages in order", async () => {
  const env = await fixture();
  const [room] = capture().rooms;
  if (!room) throw new Error("Missing room");
  const rooms = Array.from({ length: 30 }, (_, i) => ({ ...room, roomId: `document-body:d${i}` }));
  let running = 0;
  let most = 0;
  const point = await publishWorkspacePoint(
    env,
    { ...capture(), rooms },
    async (_name, _at, from) => {
      most = Math.max(most, ++running);
      // Later rooms answer first.
      await new Promise((resolve) => setTimeout(resolve, 40 - Number(from?.split(":d")[1])));
      running--;
      return [{ seq: 1, from: from ?? "" }];
    },
  );
  expect(most).toBe(6);
  for (const { roomId } of rooms)
    expect(await point.read("collab_update_log", 0, roomId)).toEqual([{ seq: 1, from: roomId }]);
});

it("lists stored pages once and verifies a shared page once per point", async () => {
  const env = await fixture();
  const [room] = capture().rooms;
  if (!room) throw new Error("Missing room");
  const point = {
    ...capture(),
    rooms: [room, { ...room, roomId: "document-body:other" }],
  };
  const rows = [{ seq: 1, body: crypto.randomUUID() }];
  await publishWorkspacePoint(env, point, async () => rows);
  let reads = 0;
  let heads = 0;
  let writes = 0;
  const points = new Proxy(env.POINTS, {
    get(target, method) {
      if (method === "put" || method === "get" || method === "head") {
        return (key: string, ...args: unknown[]) => {
          if (key.includes("/pages/")) {
            if (method === "put") writes++;
            if (method === "get") reads++;
            if (method === "head") heads++;
          }
          return Reflect.apply(target[method], target, [key, ...args]);
        };
      }
      const value: unknown = Reflect.get(target, method, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const next = { ...point, pointId: crypto.randomUUID() };
  const verified = await publishWorkspacePoint({ ...env, POINTS: points }, next, async () => rows);
  expect({ reads, heads, writes }).toEqual({ reads: 1, heads: 0, writes: 0 });
  for (const { roomId } of point.rooms)
    expect(await verified.read("collab_update_log", 0, roomId)).toEqual(rows);
});

it("finishes the reads of a failed attempt before it reports the failure", async () => {
  const env = await fixture();
  const [room] = capture().rooms;
  if (!room) throw new Error("Missing room");
  const rooms = Array.from({ length: 30 }, (_, i) => ({ ...room, roomId: `document-body:d${i}` }));
  let started = 0;
  let running = 0;
  await expect(
    publishWorkspacePoint(env, { ...capture(), rooms }, async (_name, _at, from) => {
      started++;
      if (from === "document-body:d0") throw new Error("Recovery slice unavailable");
      running++;
      await new Promise((resolve) => setTimeout(resolve, 30));
      running--;
      return [{ seq: 1 }];
    }),
  ).rejects.toThrow("Recovery slice unavailable");
  expect(running).toBe(0);
  expect(started).toBe(6);
});

it("runs one sweep at a time and continues after one that died", async () => {
  const { withSweepLease } = await import("../src/workspace-backup-lease.ts");
  const { POINTS: bucket } = await fixture();
  let finish = () => {};
  const slow = withSweepLease(bucket, () => new Promise((resolve) => (finish = resolve)));
  await expect.poll(async () => Boolean(await bucket.head("sweep.json"))).toBe(true);
  let ran = 0;
  const count = async () => void ran++;
  expect(await withSweepLease(bucket, count)).toBe(false);
  finish();
  expect(await slow).toBe(true);
  expect(await withSweepLease(bucket, count)).toBe(true);
  await expect(
    withSweepLease(bucket, async () => {
      throw new Error("Sweep failed");
    }),
  ).rejects.toThrow("Sweep failed");
  expect(await withSweepLease(bucket, count)).toBe(true);
  await bucket.put("sweep.json", JSON.stringify({ holder: "dead", until: Date.now() + 60_000 }));
  expect(await withSweepLease(bucket, count)).toBe(false);
  await bucket.put("sweep.json", JSON.stringify({ holder: "dead", until: Date.now() - 1 }));
  expect(await withSweepLease(bucket, count)).toBe(true);
  expect(ran).toBe(3);
});
