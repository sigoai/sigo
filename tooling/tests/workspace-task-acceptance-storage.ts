import type { Page } from "@playwright/test";

export async function inspectWorkspaceStorageInPage(
  page: Page,
  workspaceId: string,
): Promise<{
  readonly hasSyncDb: boolean;
  readonly syncDbNames: readonly string[];
  readonly collabDocCount: number;
}> {
  return page.evaluate(async (wsId) => {
    const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
    const encodedWs = encodeURIComponent(wsId);
    const syncDbNames = dbs
      .map((d) => d.name ?? "")
      .filter((name) => /^sigo-workspace-sync:v\d+:/.test(name) && name.endsWith(`:${encodedWs}`));

    const collabDocCount = await new Promise<number>((resolve) => {
      const req = indexedDB.open("sigo-collab-docs");
      req.addEventListener("error", () => resolve(0));
      req.addEventListener("upgradeneeded", () => {
        // Do not create stores if DB did not exist; close and report 0.
        req.transaction?.abort();
        resolve(0);
      });
      req.addEventListener("success", () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("documents")) {
          db.close();
          resolve(0);
          return;
        }
        const tx = db.transaction("documents", "readonly");
        const store = tx.objectStore("documents");
        const getAllReq = store.getAll();
        getAllReq.addEventListener("error", () => {
          db.close();
          resolve(0);
        });
        getAllReq.addEventListener("success", () => {
          const rows = Array.isArray(getAllReq.result) ? getAllReq.result : [];
          const count = rows.filter(
            (row: unknown) =>
              typeof row === "object" && row !== null && Reflect.get(row, "workspaceId") === wsId,
          ).length;
          db.close();
          resolve(count);
        });
      });
    });

    return {
      hasSyncDb: syncDbNames.length > 0,
      syncDbNames,
      collabDocCount,
    };
  }, workspaceId);
}

/**
 * Waits until the replica on this device holds the comments of the Workspace as well, and measures
 * it. `storedAt` is page time, and the sizes are of the rows as JSON text.
 */
export async function measureStoredReplica(
  page: Page,
  dbName: string,
): Promise<{
  readonly storedAt: number;
  readonly comments: number;
  readonly firstViewBytes: number;
  readonly deferredBytes: number;
  readonly diskBytes: number;
}> {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(new Error("Cannot open the replica.")));
    });
    const read = (key: string) =>
      new Promise<unknown>((resolve) => {
        const request = db.transaction("meta", "readonly").objectStore("meta").get(key);
        request.addEventListener("success", () => resolve(request.result));
      });
    const field = (value: unknown, key: string): unknown =>
      typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
    let deferred = field(await read("state"), "deferred");
    while (deferred === undefined) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      deferred = field(await read("state"), "deferred");
    }
    const storedAt = performance.now();
    const bytes = (value: unknown) => new Blob([JSON.stringify(value)]).size;
    let comments = 0;
    let deferredBytes = 0;
    for (let index = 0; index < Number(field(deferred, "chunks")); index += 1) {
      const chunk = await read(`deferred:${String(index)}`);
      deferredBytes += bytes(chunk);
      const items = field(chunk, "items");
      if (field(chunk, "collection") === "task_comments" && Array.isArray(items))
        comments += items.length;
    }
    const snapshot = field(await read("state"), "snapshot");
    let firstViewBytes = 0;
    for (let index = 0; index < Number(field(snapshot, "chunks")); index += 1)
      firstViewBytes += bytes(await read(`snapshot:${String(index)}`));
    db.close();
    const { usage = 0 } = await navigator.storage.estimate();
    return { storedAt, comments, firstViewBytes, deferredBytes, diskBytes: usage };
  }, dbName);
}
