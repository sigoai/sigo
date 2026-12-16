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
      .filter(
        (name) =>
          (name.startsWith("sigo-sync:v1:") && name.endsWith(`:workspace:${encodedWs}`)) ||
          (name.startsWith("sigo-workspace-sync:v1:") && name.endsWith(`:${encodedWs}`)),
      );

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
