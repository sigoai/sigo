import { workspaceAddressValueSchema } from "@sigo/workspaces/contract";
import { z } from "zod";

import { mapConcurrent } from "./concurrent.ts";
import { FileInventory, type FileSources } from "./workspace-backup-files.ts";
import {
  assertRecoverable,
  readArchive,
  verifyArchivedFile,
  type ArchiveBindings,
} from "./workspace-file-archive.ts";
import { workspaceFileSchema } from "./workspace-files.ts";
import { beforeSchema, digest } from "./workspace-grant-state.ts";

export interface BackupBindings extends ArchiveBindings {
  WORKSPACE_GRANTS?: import("./workspace-admission.ts").GrantNamespace;
  POINTS: R2Bucket;
  POINT_SIGNING_KEY: string;
}
export const day = 86400000;
export const retention = 30 * day;

function pageRoot(env: BackupBindings, id: string, capturedAt: number, revision = 0) {
  return (
    backupPrefix(env, id) +
    "pages/" +
    Math.floor(capturedAt / day) +
    "/" +
    (revision ? revision + "/" : "")
  );
}
const segment = z.string().regex(/^[\w-]{1,128}$/);
const count = z.int().nonnegative();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const tables = z.array(
  z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_]*$/), rows: count }),
);
const roomId = z.string().min(1);
const captureSchema = z.strictObject({
  format: z.literal(1),
  redactedThrough: count.optional(),
  workspaceId: segment,
  bindingId: z.string().min(1),
  phase: z.enum(["open", "frozen"]),
  operationId: z.uuid().nullable(),
  recoveryGeneration: z.int().positive(),
  taskNumberLimit: count,
  grantHash: hash,
  version: count,
  rosterVersion: count,
  pointId: z.uuid(),
  capturedAt: count,
  registry: z.strictObject({
    name: z.string(),
    address: workspaceAddressValueSchema.optional(),
    color: z.string(),
    createdAt: count,
    updatedAt: count,
  }),
  grants: z.strictObject({ id: segment, ...beforeSchema.shape }),
  tables,
  rooms: z.array(
    z.union([
      z.strictObject({ roomId, state: z.literal("uninitialized") }),
      z.strictObject({
        roomId,
        state: z.enum(["open", "closed"]),
        generation: z.int().positive(),
        schemaVersion: z.int().positive(),
        snapshotSeq: count,
        tailSeq: count,
        tables,
      }),
    ]),
  ),
});
const manifestSchema = captureSchema.extend({
  environment: segment,
  files: z.array(workspaceFileSchema),
  pages: z.array(
    z.strictObject({
      name: z.string(),
      offset: count,
      roomId: z.string().nullable(),
      byteLength: count,
      digest: hash,
      // Points from before pages were sized by their text have eight rows in each page.
      rows: z.int().positive().optional(),
    }),
  ),
});
type Manifest = z.infer<typeof manifestSchema>;
type Row = Record<string, SqlStorageValue>;
/** Reads rows from `offset`: as many as the page there still has, and always at least one. */
type Read = (name: string, offset: number, roomId?: string) => Promise<Row[]>;
export type VerifiedWorkspacePoint = Omit<Manifest, "pages"> & { digest: string; read: Read };

const utf8 = new TextEncoder();
function base64(bytes: ArrayBuffer) {
  const array = new Uint8Array(bytes);
  let raw = "";
  for (let i = 0; i < array.length; i += 8192)
    raw += String.fromCharCode(...array.subarray(i, i + 8192));
  return btoa(raw);
}
function bytes(value: string) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0)).buffer;
}
const rows = z.array(
  z.record(
    z.string(),
    z.union([
      z.string(),
      z.number(),
      z.null(),
      z.strictObject({ blob: z.string() }).transform((v) => bytes(v.blob)),
    ]),
  ),
);
async function signingKey(env: BackupBindings) {
  return crypto.subtle.importKey(
    "raw",
    utf8.encode(z.string().min(32).parse(env.POINT_SIGNING_KEY)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
export function backupPrefix(env: BackupBindings, id: string) {
  return "v1/" + segment.parse(env.ENVIRONMENT) + "/" + segment.parse(id) + "/";
}
function inventory(point: z.infer<typeof captureSchema>) {
  return [
    { roomId: null, tables: point.tables },
    ...point.rooms.filter((r) => r.state !== "uninitialized"),
  ].flatMap(({ roomId, tables }) => tables.map((table) => ({ ...table, roomId })));
}
const LEGACY_PAGE_ROWS = 8;
// A Worker has at most six requests waiting for their answer. One after the other, a Workspace with a few
// hundred opened descriptions takes longer than the five minutes between two sweeps.
export const PARALLEL_READS = 6;
// R2 can return InternalError (10001) after accepting a request. The writes below
// are conditional and the complete signed point is read back before publication.
async function retryPointIO<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      if (attempt >= 3 || !(error instanceof Error) || !error.message.endsWith("(10001)"))
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
}

async function readPage(
  env: BackupBindings,
  root: string,
  page: Manifest["pages"][number],
  size: number,
) {
  const object = await readArchive(() => retryPointIO(() => env.POINTS.get(root + page.digest)));
  if (!object || object.size !== page.byteLength) throw new Error("Incomplete backup");
  const raw = await readArchive(() => object.text());
  if ((await digest(raw)) !== page.digest) throw new Error("Corrupt backup");
  return rows.length(size).parse(JSON.parse(raw));
}

async function available(
  env: BackupBindings,
  id: string,
  point: { grantHash: string; redactedThrough?: number | undefined },
) {
  await assertRecoverable(env, id);
  await env.WORKSPACE_GRANTS?.getByName(id).backupCut(
    id,
    point.grantHash,
    point.redactedThrough ?? 0,
  );
}

// Listing a daily page set takes a few requests even when it contains thousands
// of pages. The conditional put still protects concurrent writes. Publication
// verifies every referenced digest against the stored bytes, including reused pages.
async function existingPages(bucket: R2Bucket, prefix: string) {
  const keys = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await retryPointIO(() =>
      bucket.list({ prefix, limit: 1000, ...(cursor && { cursor }) }),
    );
    for (const object of page.objects) keys.add(object.key);
    if (!page.truncated) return keys;
    cursor = page.cursor;
  }
}

export async function publishWorkspacePoint(
  env: BackupBindings & FileSources,
  source: unknown,
  read: Read,
) {
  const point = captureSchema.parse(source);
  await available(env, point.workspaceId, point);
  if (
    point.grants.id !== point.workspaceId ||
    point.grants.version !== point.version ||
    point.grants.rosterVersion !== point.rosterVersion
  )
    throw new Error("Mismatched grant inventory");
  const root = backupPrefix(env, point.workspaceId) + point.pointId + "/";
  await env.POINTS.put(
    backupPrefix(env, point.workspaceId) + "history/" + point.capturedAt + "/" + point.pointId,
    "1",
    { onlyIf: { etagDoesNotMatch: "*" } },
  );
  const files = new FileInventory();
  const options = { onlyIf: { etagDoesNotMatch: "*" } };
  const directory = pageRoot(env, point.workspaceId, point.capturedAt, point.redactedThrough);
  const existing = await existingPages(env.POINTS, directory);
  // The rows in a page set the offset of the next one, so only different tables can go at the same time.
  const publishTable = async ({
    name,
    roomId,
    rows: total,
  }: ReturnType<typeof inventory>[number]) => {
    const pages: Manifest["pages"] = [];
    for (let offset = 0; offset < total;) {
      const batch = await read(name, offset, roomId ?? undefined);
      if (batch.length === 0 || batch.length > total - offset)
        throw new Error("Incomplete recovery slice");
      if (!roomId) files.add(point.workspaceId, name, batch);
      if (name === "collab_meta")
        for (const row of batch) if (row.key === "document_edit_key") row.value = null;
      const raw = JSON.stringify(batch, (_, value: unknown) =>
        value instanceof ArrayBuffer ? { blob: base64(value) } : value,
      );
      const page = {
        name,
        roomId,
        offset,
        rows: batch.length,
        byteLength: utf8.encode(raw).length,
        digest: await digest(raw),
      };
      const key = directory + page.digest;
      if (!existing.has(key)) {
        await retryPointIO(() => env.POINTS.put(key, raw, options));
        existing.add(key);
      }
      pages.push(page);
      offset += page.rows;
    }
    return pages;
  };
  // The verification at the end reads every page back.
  const pages = (await mapConcurrent(inventory(point), PARALLEL_READS, publishTable)).flat();
  const payload = JSON.stringify(
    manifestSchema.parse({
      ...point,
      environment: env.ENVIRONMENT,
      pages,
      files: await files.protect(env, point.workspaceId),
    }),
  );
  await available(env, point.workspaceId, point);
  const signature = base64(
    await crypto.subtle.sign("HMAC", await signingKey(env), utf8.encode(payload)),
  );
  const manifest = JSON.stringify({ payload, signature });
  if (!(await retryPointIO(() => env.POINTS.put(root + "manifest", manifest, options))))
    throw new Error("Duplicate recovery point");
  return verifiedWorkspacePoint(env, point.workspaceId, point.pointId);
}

export async function verifiedWorkspacePoint(
  env: BackupBindings,
  id: string,
  pointId: string,
): Promise<VerifiedWorkspacePoint> {
  const root = backupPrefix(env, id) + z.uuid().parse(pointId) + "/";
  if (await readArchive(() => retryPointIO(() => env.POINTS.head(root + "withdrawn"))))
    throw new Error("Recovery point withdrawn");
  const object = await readArchive(() => retryPointIO(() => env.POINTS.get(root + "manifest")));
  if (!object) throw new Error("Missing recovery point");
  const { payload, signature } = z
    .strictObject({ payload: z.string(), signature: z.string() })
    .parse(JSON.parse(await readArchive(() => object.text())));
  if (
    !(await crypto.subtle.verify(
      "HMAC",
      await signingKey(env),
      bytes(signature),
      utf8.encode(payload),
    ))
  )
    throw new Error("Invalid recovery signature");
  const { pages, ...point } = manifestSchema.parse(JSON.parse(payload));
  const age = Date.now() - point.capturedAt;
  if (
    age < 0 ||
    age >= retention ||
    point.workspaceId !== id ||
    point.grants.id !== id ||
    point.environment !== env.ENVIRONMENT ||
    point.pointId !== pointId ||
    point.version !== point.grants.version ||
    point.rosterVersion !== point.grants.rosterVersion
  )
    throw new Error("Invalid recovery scope");
  await available(env, id, point);
  for (const ref of point.files) {
    if (ref.workspaceId !== id) throw new Error("Wrong file scope");
    await verifyArchivedFile(env, ref);
  }
  const directory = pageRoot(env, id, point.capturedAt, point.redactedThrough);
  const index = new Map<string, { offset: number; rows: number; load: () => Promise<Row[]> }[]>();
  const loads = new Map<string, { size: number; byteLength: number; load: () => Promise<Row[]> }>();
  let next = 0;
  for (const { name, roomId, rows: total } of inventory(point)) {
    const slices = [];
    for (let offset = 0; offset < total;) {
      const page = pages[next++];
      if (!page || page.name !== name || page.roomId !== roomId || page.offset !== offset)
        throw new Error("Missing recovery slice");
      const size = page.rows ?? Math.min(LEGACY_PAGE_ROWS, total - offset);
      if (size > total - offset) throw new Error("Invalid recovery inventory");
      const load = () => readPage(env, directory, page, size);
      const shared = loads.get(page.digest);
      if (shared && (shared.size !== size || shared.byteLength !== page.byteLength))
        throw new Error("Inconsistent recovery page");
      if (!shared) loads.set(page.digest, { size, byteLength: page.byteLength, load });
      slices.push({ offset, rows: size, load });
      offset += size;
    }
    index.set(JSON.stringify([name, roomId]), slices);
  }
  if (next !== pages.length) throw new Error("Invalid recovery inventory");
  await mapConcurrent([...loads.values()], PARALLEL_READS, async ({ load }) => void (await load()));
  await available(env, id, point);
  return {
    ...point,
    digest: await digest(payload),
    async read(name, offset, room) {
      await available(env, id, point);
      if (Date.now() - point.capturedAt >= retention || (await env.POINTS.head(root + "withdrawn")))
        throw new Error("Recovery point unavailable");
      const slice = index
        .get(JSON.stringify([name, room ?? null]))
        ?.find((page) => page.offset <= offset && offset < page.offset + page.rows);
      if (!slice) throw new Error("Unknown recovery slice");
      const result = (await slice.load()).slice(offset - slice.offset);
      await available(env, id, point);
      return result;
    },
  };
}
