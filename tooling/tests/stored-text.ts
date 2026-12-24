import type { Page } from "@playwright/test";

/** Everything the origin stored, with bytes read as Latin-1 so terminal output stays searchable. */
export async function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const found: string[] = [document.cookie];
    const latin1 = new TextDecoder("latin1");
    const add = (value: unknown, depth = 0): void => {
      if (depth > 12) throw new Error("A stored value is too deep to check.");
      if (value instanceof ArrayBuffer) found.push(latin1.decode(value));
      else if (ArrayBuffer.isView(value))
        found.push(latin1.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)));
      else if (value instanceof Map || value instanceof Set)
        for (const item of value) add(item, depth + 1);
      else if (typeof value === "object" && value !== null)
        for (const [key, item] of Object.entries(value)) {
          found.push(key);
          add(item, depth + 1);
        }
      else found.push(String(value));
    };
    for (const storage of [localStorage, sessionStorage])
      add(Object.fromEntries(Object.entries(storage)));
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.addEventListener("success", () => resolve(request.result));
        request.addEventListener("error", () => reject(request.error));
      });
      for (const store of database.objectStoreNames) {
        const all = await new Promise<unknown[]>((resolve, reject) => {
          const request = database.transaction(store).objectStore(store).getAll();
          request.addEventListener("success", () => resolve(request.result));
          request.addEventListener("error", () => reject(request.error));
        });
        found.push(`${name}/${store}`);
        add(all);
      }
      database.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        if (response) add(await response.arrayBuffer());
      }
    }
    const files = async (directory: FileSystemDirectoryHandle): Promise<void> => {
      for await (const handle of (
        directory as unknown as { values(): AsyncIterable<FileSystemHandle> }
      ).values()) {
        found.push(handle.name);
        if (handle.kind === "directory") await files(handle as FileSystemDirectoryHandle);
        else add(await (await (handle as FileSystemFileHandle).getFile()).arrayBuffer());
      }
    };
    await files(await navigator.storage.getDirectory());
    return found.join("\n");
  });
}
