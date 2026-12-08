import type { CoreSession, DocInvalidatedEvent } from "@sigo/environment/server";
import type { LayoutDocument } from "@sigo/layout/contract";
import { expect, test } from "vitest";

import { LayoutWatchHub, type SharedDocInvalidationSource } from "../src/layout-watch.ts";

// Layout watch hub (SIGO-196 review F6 / SIGO-264): multiple windows/tabs subscribing to the same core share a single event listener;
// as consumers close one by one, only the last one leaving unsubscribes and allows re-subscribing later.

function fakeSharedSource() {
  let version = 1;
  let opens = 0;
  let aborts = 0;
  const listeners = new Set<(event: DocInvalidatedEvent) => void>();
  const sharedEvents: SharedDocInvalidationSource = {
    onDocInvalidated(listener) {
      opens += 1;
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener)) aborts += 1;
      };
    },
  };
  const documents = {
    read: async () => ({ version, value: { spaces: [] } as LayoutDocument }),
    write: async () => ({ kind: "conflict" as const }),
  };
  const core = {
    coreId: "core-1",
    name: "core",
    directory: { cores: [] },
    documents: () => documents,
    terminal: () => {
      throw new Error("unused");
    },
    observe: () => {
      throw new Error("unused");
    },
    run: () => {
      throw new Error("unused");
    },
    kill: () => {
      throw new Error("unused");
    },
    label: () => {
      throw new Error("unused");
    },
    screen: () => {
      throw new Error("unused");
    },
    openActive: () => {
      throw new Error("unused");
    },
    input: () => {
      throw new Error("unused");
    },
  } as unknown as CoreSession;
  return {
    core,
    sharedEvents,
    counts: () => ({ opens, aborts }),
    /** External client writes a version and emits a doc invalidation signal through the shared event source. */
    async write() {
      version += 1;
      for (const listener of listeners) {
        listener({
          coreId: "core-1",
          docName: "herdr-app",
          version,
          reason: "event",
        });
      }
    },
  };
}

async function nextWithin<T>(generator: AsyncGenerator<T>, ms = 2000) {
  return Promise.race([
    generator.next(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("没有在时限内拿到快照。")), ms),
    ),
  ]);
}

test("两个订阅者共用一条共享失效监听，逐个释放后上游才卸载", async () => {
  const fake = fakeSharedSource();
  const hub = new LayoutWatchHub(fake.sharedEvents);
  const abortA = new AbortController();
  const abortB = new AbortController();
  const a = await hub.subscribe(fake.core, abortA.signal);
  const b = await hub.subscribe(fake.core, abortB.signal);
  expect((await nextWithin(a.snapshots)).value).toMatchObject({ version: 1 });
  expect((await nextWithin(b.snapshots)).value).toMatchObject({ version: 1 });
  await expect.poll(() => fake.counts().opens).toBe(1);

  await fake.write();
  expect((await nextWithin(a.snapshots)).value).toMatchObject({ version: 2 });
  expect((await nextWithin(b.snapshots)).value).toMatchObject({ version: 2 });

  a.close();
  a.close();
  expect(fake.counts()).toMatchObject({ opens: 1, aborts: 0 });
  await fake.write();
  expect((await nextWithin(b.snapshots)).value).toMatchObject({ version: 3 });

  b.close();
  await expect.poll(() => fake.counts().aborts).toBe(1);

  // After everyone leaves, subscribing again re-attaches the shared listener.
  const abortC = new AbortController();
  const c = await hub.subscribe(fake.core, abortC.signal);
  expect((await nextWithin(c.snapshots)).value).toMatchObject({ version: 3 });
  await expect.poll(() => fake.counts().opens).toBe(2);
  c.close();
  abortA.abort();
  abortB.abort();
  abortC.abort();
});
