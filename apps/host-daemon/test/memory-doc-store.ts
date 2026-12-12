import type { LayoutSnapshot } from "@sigo/layout/contract";
import type { CoreDocuments } from "@sigo/layout/server";

/**
 * In-memory herdr doc store holding the `herdr-app` layout entry, comparing versions with core doc.set semantics: version increments per write, returning conflict on mismatch.
 * Queued changes in `beforeWrite` land preemptively before the next write, simulating concurrent writes from other devices between read and write.
 * This guards layout server branching logic; hc wire protocol is covered by real-core tests in tooling/tests.
 */
export interface MemoryDocStore {
  docStore: CoreDocuments;
  /** Preemptive changes applied before the next write (concurrent writes), each consumed once in order. */
  beforeWrite: ((value: LayoutSnapshot) => LayoutSnapshot)[];
  /** Changes applied right after a successful write (simulating another client splitting the terminal back before finalization), each consumed once in order. */
  afterWrite: ((value: LayoutSnapshot) => LayoutSnapshot)[];
  /** Direct write by another device (bypassing server), returning the new version. */
  replace(value: LayoutSnapshot): number;
  current(): { version: number; value: LayoutSnapshot };
}

export function memoryDocStore(initial: object): MemoryDocStore {
  let current = { version: 1, value: structuredClone(initial) as LayoutSnapshot };
  const beforeWrite: ((value: LayoutSnapshot) => LayoutSnapshot)[] = [];
  const afterWrite: ((value: LayoutSnapshot) => LayoutSnapshot)[] = [];
  const docStore: CoreDocuments = {
    read: async (name) => {
      if (name !== "herdr-app") throw new Error(`unexpected doc ${name}`);
      return structuredClone(current);
    },
    async write(name, version, value) {
      if (name !== "herdr-app") throw new Error(`unexpected doc ${name}`);
      const concurrent = beforeWrite.shift();
      if (concurrent) current = { version: current.version + 1, value: concurrent(current.value) };
      if (version !== current.version) return { kind: "conflict" };
      current = { version: version + 1, value: structuredClone(value) };
      const after = afterWrite.shift();
      if (after) current = { version: current.version + 1, value: after(current.value) };
      return { kind: "result", value: { version: current.version } };
    },
  };
  const replace = (value: LayoutSnapshot) => {
    current = { version: current.version + 1, value: structuredClone(value) };
    return current.version;
  };
  return { docStore, beforeWrite, afterWrite, replace, current: () => structuredClone(current) };
}
