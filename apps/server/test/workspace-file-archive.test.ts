import { Miniflare } from "miniflare";
import { afterAll, expect, it } from "vitest";

import { createR2CollabBlobStorage } from "../src/collab-rooms-module.ts";
import archive from "../src/workspace-file-archive-worker.ts";
import { repairWorkspaceFile, sealWorkspaceFiles } from "../src/workspace-file-archive.ts";
import { protectWorkspaceFile } from "../src/workspace-files.ts";

const key = "workspaces/w1/attachments/a1";
const mf = new Miniflare({
  modules: true,
  script: "export default {}",
  r2Buckets: ["source", "archive"],
});
afterAll(async () => {
  await mf.dispose();
});

async function fixture() {
  const source = (await mf.getR2Bucket("source")) as unknown as R2Bucket;
  const files = (await mf.getR2Bucket("archive")) as unknown as R2Bucket;
  const env = { FILES: files, ENVIRONMENT: "staging" };
  const ingest = {
    environment: "staging",
    fetch: (request: Request) => {
      request.headers.set("content-length", "3");
      return archive.fetch(request, env);
    },
  };
  return { source, files, env, ingest };
}

it("accepts only immutable verified uploads and deduplicates within one Workspace", async () => {
  const { source, env, ingest } = await fixture();
  await source.put(key, "abc");
  const ref = await protectWorkspaceFile(source, key, ingest);
  expect(ref).toMatchObject({
    workspaceId: "w1",
    environment: "staging",
    kind: "attachment",
    logicalId: "a1",
    byteLength: 3,
    digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
  await source.put(key, "xyz");
  await expect(protectWorkspaceFile(source, key, ingest)).rejects.toThrow(
    "backup verification failed",
  );
  expect(
    (await archive.fetch(new Request("https://private/files", { method: "DELETE" }), env)).status,
  ).toBe(405);
});

it.each([
  "workspaces/w2/attachments/a2",
  "workspaces/w2/revisions/r2.json",
  "workspace-copies/w2/e2/v2/body.html",
  "workspace-copies/w2/e2/v2/phone.png",
  "workspace-copies/w2/e2/v2/desktop.png",
])("repairs only the approved missing file %s", async (file) => {
  const { source, env, ingest } = await fixture();
  await source.put(file, "abc");
  const ref = await protectWorkspaceFile(source, file, ingest);
  await source.delete(file);
  const scope = { workspaceId: "w2", key: file, ref, source, authorize: async () => true };
  await expect(repairWorkspaceFile(env, { ...scope, workspaceId: "w1" })).rejects.toThrow(
    "recovery refused",
  );
  await expect(
    repairWorkspaceFile(env, { ...scope, ref: { ...ref, byteLength: 9 } }),
  ).rejects.toThrow("Missing Workspace file evidence");
  let active = true;
  await expect(
    repairWorkspaceFile(env, {
      ...scope,
      authorize: async () => {
        const ok = active;
        active = false;
        return ok;
      },
    }),
  ).rejects.toThrow("recovery revoked");
  expect(await source.head(file)).toBeNull();
  await repairWorkspaceFile(env, scope);
  expect(await (await source.get(file))?.text()).toBe("abc");
  await source.put(file, "later");
  await expect(repairWorkspaceFile(env, scope)).rejects.toThrow("already exists");
  expect(await (await source.get(file))?.text()).toBe("later");
});

it("holds the source when the private service cannot verify or the upload is interrupted", async () => {
  const source = (await mf.getR2Bucket("source")) as unknown as R2Bucket;
  await source.put(key, "abc");
  const storage = createR2CollabBlobStorage(
    source,
    {
      environment: "staging",
      fetch: async () => new Response(null, { status: 503 }),
    },
    () => "w1",
  );
  await expect(storage.delete(key)).rejects.toThrow("backup verification failed");
  expect(await (await source.get(key))?.text()).toBe("abc");
});

it("withdraws damaged bytes and gives permanent deletion precedence even over valid receipts", async () => {
  const { source, files, env, ingest } = await fixture();
  const file = "workspaces/w3/revisions/r3.json";
  await source.put(file, "abc");
  const ref = await protectWorkspaceFile(source, file, ingest);
  const blob = "v1/staging/w3/bytes/" + ref.digest;
  await files.put(blob, "bad");
  await source.delete(file);
  const scope = { workspaceId: "w3", key: file, ref, source, authorize: async () => true };
  await expect(repairWorkspaceFile(env, scope)).rejects.toThrow("Invalid backup digest");
  await files.put(blob, "abc");
  await sealWorkspaceFiles(env, "w3", async () => true);
  await expect(repairWorkspaceFile(env, scope)).rejects.toThrow("permanent deletion");
  expect(await source.head(file)).toBeNull();
  await source.put(file, "abc");
  await expect(protectWorkspaceFile(source, file, ingest)).rejects.toThrow(
    "backup verification failed",
  );
});

it("refuses foreign keys during permanent cleanup even when a restored row points to one", async () => {
  const source = (await mf.getR2Bucket("source")) as unknown as R2Bucket;
  await source.put(key, "abc");
  await expect(createR2CollabBlobStorage(source, "purge", () => "w2").delete(key)).rejects.toThrow(
    "Workspace file owner",
  );
  expect(await source.head(key)).not.toBeNull();
  await createR2CollabBlobStorage(source, "purge", () => "w1").delete(key);
  expect(await source.head(key)).toBeNull();
});

it("keeps identical files in separate Workspaces and rejects a changed source before collection", async () => {
  const { source, files, ingest } = await fixture();
  for (const id of ["a", "b"]) {
    const file = `workspaces/${id}/attachments/shared`;
    await source.put(file, "abc");
    await protectWorkspaceFile(source, file, ingest);
    await protectWorkspaceFile(source, file, ingest);
    expect((await files.list({ prefix: `v1/staging/${id}/bytes/` })).objects).toHaveLength(1);
  }
  const file = "workspaces/b/attachments/shared";
  const store = createR2CollabBlobStorage(
    source,
    {
      ...ingest,
      fetch: async (request) => {
        const response = await ingest.fetch(request);
        await source.put(file, "new");
        return response;
      },
    },
    () => "b",
  );
  await expect(store.delete(file)).rejects.toThrow("backup verification failed");
  expect(await (await source.get(file))?.text()).toBe("new");
});

it("repairs a pre-migration Workspace copy using the original path and pinned version", async () => {
  const { source, env, ingest } = await fixture();
  const file = "workspace-copies/c/e/body.html";
  await source.put(file, "abc");
  const ref = await protectWorkspaceFile(source, file, ingest, 12);
  await source.delete(file);
  const scope = { workspaceId: "c", key: file, ref, source, authorize: async () => true };
  await expect(repairWorkspaceFile(env, { ...scope, legacyVersion: 13 })).rejects.toThrow(
    "recovery refused",
  );
  await repairWorkspaceFile(env, { ...scope, legacyVersion: 12 });
  expect(await (await source.get(file))?.text()).toBe("abc");
});
