// Seam 1: real Miniflare CollabRoom + WorkspaceStore tests for room generations, >250 KB idle/empty
// compaction, online idle socket generation switch, and offline 3-way `syncedBase` `blockId` replay (SIGO-791).
import "fake-indexeddb/auto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  clearAllCollabStorage,
  createIndexedDbCollabPersistence,
  openCollabDocument,
  type CollabDocumentSession,
  type CollabSessionError,
} from "@sigo/collab/client";
import {
  COLLAB_COMPACTION_THRESHOLD_BYTES,
  COLLAB_MAX_STATE_BYTES,
  COLLAB_XML_FRAGMENT_NAME,
  formatTaskDescriptionRoomId,
  type CollabRoomMetricEvent,
  type CollabRoomStats,
} from "@sigo/collab/schema";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import {
  createMiniflareCollabConnector,
  createMiniflareFetch,
  createMiniflareSyncConnector,
  createWorkspaceViaApi,
  joinMemberViaInviteLink,
  testTasksCollection,
} from "./collab-room-helpers.ts";
import { startService, type TestService } from "./service.ts";

let activeService: TestService | undefined;
const tempDirs: string[] = [];

afterEach(async () => {
  await activeService?.dispose();
  activeService = undefined;
  await clearAllCollabStorage();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const roomStatsSchema = z.object({
  generation: z.number().int().positive(),
  stateBytes: z.number().int().nonnegative(),
  maxStateBytes: z.number().int().positive(),
  compactionThresholdBytes: z.number().int().positive(),
  compactionDirty: z.boolean(),
  compactionCount: z.number().int().nonnegative(),
  lastCompactedAt: z.number().int().nullable(),
  lastCompactedFromBytes: z.number().int().nullable(),
  lastCompactedToBytes: z.number().int().nullable(),
  lastActivityAt: z.number().int().nullable(),
  openConnections: z.number().int().nonnegative(),
});

async function readRoomStats(
  service: TestService,
  workspaceId: string,
  roomId: string,
): Promise<CollabRoomStats> {
  const res = await service.fetch(
    `/__test/room-stats?workspaceId=${encodeURIComponent(workspaceId)}&roomId=${encodeURIComponent(roomId)}`,
  );
  expect(res.status).toBe(200);
  return roomStatsSchema.parse(await res.json());
}

async function readRoomMetrics(
  service: TestService,
  workspaceId: string,
  roomId: string,
): Promise<readonly CollabRoomMetricEvent[]> {
  const res = await service.fetch(
    `/__test/room-metrics?workspaceId=${encodeURIComponent(workspaceId)}&roomId=${encodeURIComponent(roomId)}`,
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { metrics: CollabRoomMetricEvent[] };
  return body.metrics;
}

async function readWorkspaceRoomGeneration(
  service: TestService,
  workspaceId: string,
  roomId: string,
): Promise<number | null> {
  const res = await service.fetch(
    `/__test/list-rooms?workspaceId=${encodeURIComponent(workspaceId)}`,
  );
  expect(res.status).toBe(200);
  const parsed = z
    .object({
      rooms: z.array(z.object({ roomId: z.string(), generation: z.number().int().positive() })),
    })
    .parse(await res.json());
  return parsed.rooms.find((r) => r.roomId === roomId)?.generation ?? null;
}

/**
 * Inflates a live collaborative room past the real 250 KB compaction threshold using two real
 * synced sessions interleaving edits on a temporary scratch paragraph, then deletes the scratch
 * paragraph so the live document remains compact while Yjs history exceeds 250 KB.
 */
async function inflateRoomHistoryPastThreshold(
  authorSession: CollabDocumentSession,
  interleaverSession: CollabDocumentSession,
  targetBytes: number = COLLAB_COMPACTION_THRESHOLD_BYTES + 20 * 1024,
): Promise<string> {
  const scratchMarker = "COEDITEDHISTORY:";
  const scratchPayload = `${scratchMarker}${"a".repeat(26_000)}`;
  authorSession.appendParagraph(scratchPayload);

  // Wait for interleaverSession to receive the paragraph.
  await expect
    .poll(() => interleaverSession.getMarkdown(), { timeout: 10_000 })
    .toContain(scratchMarker);

  // Interleave 1-character inserts from a second Yjs clientID into the live paragraph's XmlText
  // so Yjs splits the run into ~26,000 live 1-char Item structs (>270 KB encoded, <512 KB cap)
  // that flatten cleanly into a single ~39 KB Item on compaction with identical text.
  const fragment = interleaverSession.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  const children = fragment.toArray();
  const targetIdx = children.length - 1;
  const targetEl = children[targetIdx] as
    | { get(idx: number): { insert(pos: number, str: string): void; length: number } }
    | undefined;
  if (!targetEl) {
    throw new Error("Expected co-edited paragraph element");
  }
  const targetText = targetEl.get(0);
  interleaverSession.document.transact(() => {
    const initialLen = targetText.length;
    for (let pos = initialLen - 1; pos > scratchMarker.length; pos -= 2) {
      targetText.insert(pos, "b");
    }
  });

  await expect
    .poll(() => authorSession.getStateByteLength(), { timeout: 10_000 })
    .toBeGreaterThan(targetBytes);
  return authorSession.getMarkdown();
}

describe("CollabRoom generations, idle compaction, and stale_generation replay (SIGO-791)", () => {
  it("compacts >250 KB state when empty, increments generation in collab_meta and ws_rooms, and replays offline client 3-way blockId patches safely", async () => {
    const persistRoot = mkdtempSync(join(tmpdir(), "sigo-collab-gen-replay-"));
    tempDirs.push(persistRoot);
    const service = await startService({ collabHost: true, persistRoot });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice-gen@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob-gen@example.com" });
    const carol = await createTestAccount(d1, { name: "Carol", email: "carol-gen@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "Generations",
      key: "GEN",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);
    await joinMemberViaInviteLink(service, alice.sessionToken, carol.sessionToken, workspace.id);

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const taskId = "task-gen-replay-1";
    const roomId = formatTaskDescriptionRoomId(taskId);
    await syncSession.mutate({
      mutationId: "create-gen-task-1",
      type: "collab_test.create",
      payload: {
        id: taskId,
        title: "Generation replay task",
        seedMarkdown: "Alpha\n\nBravo\n\nCharlie\n\nShared",
      },
    });
    syncSession.close();

    const alicePersistence = createIndexedDbCollabPersistence("sigo-gen-replay-alice");
    const aliceErrors: CollabSessionError[] = [];
    const aliceGenerations: number[] = [];

    const aliceClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: alicePersistence,
      onError: (err) => aliceErrors.push(err),
      onGenerationChange: (gen) => aliceGenerations.push(gen),
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const bobClient1 = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const carolClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => carol.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    await Promise.all([aliceClient.synced, bobClient1.synced, carolClient.synced]);
    await expect.poll(() => aliceClient.getMarkdown()).toBe("Alpha\n\nBravo\n\nCharlie\n\nShared");
    expect(aliceClient.getGeneration()).toBe(1);
    expect(await readWorkspaceRoomGeneration(service, workspace.id, roomId)).toBe(1);

    const [idAlpha, idBravo, idCharlie, idShared] = aliceClient.getBlockIds();
    if (!idAlpha || !idBravo || !idCharlie || !idShared) {
      throw new Error("Expected 4 initial blockIds");
    }

    // 1. Alice goes offline and edits ONLY a subset of blocks (Alpha, Shared, deletes Charlie, adds Delta).
    //    Alice does NOT touch Bravo.
    aliceClient.setOnline(false);
    expect(aliceClient.updateBlockText(idAlpha, "Alpha edited offline by Alice")).toBe(true);
    expect(aliceClient.updateBlockText(idShared, "Shared edited offline by Alice")).toBe(true);
    expect(aliceClient.deleteBlock(idCharlie)).toBe(true);
    aliceClient.appendParagraph("Delta added offline by Alice");
    await aliceClient.flushPersistence();

    // 2. While Alice is offline, Bob + Carol inflate Yjs history past 250 KB, then leave -> room compacts gen-1 -> gen-2!
    const inflatedMarkdown = await inflateRoomHistoryPastThreshold(bobClient1, carolClient);
    const inflatedIds = bobClient1.getBlockIds();
    await expect
      .poll(async () => (await readRoomStats(service, workspace.id, roomId)).stateBytes, {
        timeout: 10_000,
      })
      .toBeGreaterThan(COLLAB_COMPACTION_THRESHOLD_BYTES);

    await bobClient1.destroy();
    await carolClient.destroy();

    await expect
      .poll(async () => (await readRoomStats(service, workspace.id, roomId)).generation, {
        timeout: 10_000,
      })
      .toBe(2);

    const statsAfterCompact = await readRoomStats(service, workspace.id, roomId);
    expect(statsAfterCompact.compactionCount).toBe(1);
    expect(statsAfterCompact.lastCompactedFromBytes).toBeGreaterThan(
      COLLAB_COMPACTION_THRESHOLD_BYTES,
    );
    expect(statsAfterCompact.stateBytes).toBeLessThan(
      (statsAfterCompact.lastCompactedFromBytes ?? 0) / 4,
    );
    expect(await readWorkspaceRoomGeneration(service, workspace.id, roomId)).toBe(2);

    const metrics = await readRoomMetrics(service, workspace.id, roomId);
    expect(metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "collab_room_compacted",
          fromGeneration: 1,
          toGeneration: 2,
          closedConnections: 0,
        }),
      ]),
    );

    // 3. Bob reconnects on gen-2, verifies content & blockIds survived compaction intact, and edits
    //    untouched Bravo + concurrently edits Shared + adds Echo.
    const bobClient2 = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await bobClient2.synced;
      expect(bobClient2.getGeneration()).toBe(2);
      expect(bobClient2.getMarkdown()).toBe(inflatedMarkdown);
      expect(bobClient2.getBlockIds()).toEqual(inflatedIds);

      expect(bobClient2.updateBlockText(idBravo, "Bravo edited by Bob on gen-2")).toBe(true);
      expect(bobClient2.updateBlockText(idShared, "Shared edited by Bob on gen-2")).toBe(true);
      bobClient2.appendParagraph("Echo added by Bob on gen-2");
      await expect.poll(() => bobClient2.getMarkdown()).toContain("Echo added by Bob on gen-2");

      // 4. Alice reconnects with stale generation 1 -> receives `stale_generation`, loads gen-2,
      //    and replays ONLY her 3-way blockId patches without overwriting Bob's Bravo edit or dropping Shared!
      aliceClient.setOnline(true);

      await expect.poll(() => aliceClient.getGeneration(), { timeout: 10_000 }).toBe(2);
      expect(aliceGenerations).toContain(2);
      expect(aliceErrors.some((e) => e.code === "stale_generation")).toBe(true);

      await expect
        .poll(() => bobClient2.getMarkdown(), { timeout: 10_000 })
        .toContain("Alpha edited offline by Alice");
      await expect
        .poll(() => bobClient2.getMarkdown(), { timeout: 10_000 })
        .toContain("Delta added offline by Alice");
      await expect
        .poll(() => bobClient2.getMarkdown(), { timeout: 10_000 })
        .toContain("Shared edited offline by Alice");

      const finalBob = bobClient2.getMarkdown();
      const finalAlice = aliceClient.getMarkdown();
      expect(finalAlice).toBe(finalBob);
      expect(finalBob).toContain("Alpha edited offline by Alice");
      expect(finalBob).toContain("Bravo edited by Bob on gen-2");
      expect(finalBob).not.toContain("Charlie");
      expect(finalBob).toContain("Shared edited by Bob on gen-2");
      expect(finalBob).toContain("Shared edited offline by Alice");
      expect(finalBob).toContain("Delta added offline by Alice");
      expect(finalBob).toContain("Echo added by Bob on gen-2");

      // Every block retains a unique blockId.
      const finalIds = bobClient2.getBlockIds();
      expect(new Set(finalIds).size).toBe(finalIds.length);
      expect(finalIds).toContain(idAlpha);
      expect(finalIds).toContain(idBravo);
      expect(finalIds).not.toContain(idCharlie);
    } finally {
      await aliceClient.destroy();
      await bobClient2.destroy();
    }

    // 5. After Worker restart, gen-2 and all converged edits reload cleanly from SQLite.
    await service.restart();
    const verifier = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => carol.sessionToken,
      persistence: false,
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    try {
      await verifier.synced;
      expect(verifier.getGeneration()).toBe(2);
      expect(verifier.getMarkdown()).toContain("Alpha edited offline by Alice");
      expect(verifier.getMarkdown()).toContain("Bravo edited by Bob on gen-2");
      expect(verifier.getMarkdown()).toContain("Shared edited by Bob on gen-2");
      expect(verifier.getMarkdown()).toContain("Shared edited offline by Alice");
      expect(verifier.getMarkdown()).toContain("Delta added offline by Alice");
      expect(verifier.getMarkdown()).toContain("Echo added by Bob on gen-2");
    } finally {
      await verifier.destroy();
    }
  });

  it("switches online idle sockets to gen-2 via idle alarm before swapping Y.Doc, preserves subsequent edits without dangling clocks, and keeps 512 KB cap", async () => {
    const service = await startService({ collabHost: true });
    activeService = service;
    const d1 = await service.d1();

    const alice = await createTestAccount(d1, { name: "Alice", email: "alice-idle@example.com" });
    const bob = await createTestAccount(d1, { name: "Bob", email: "bob-idle@example.com" });
    const workspace = await createWorkspaceViaApi(service, alice.sessionToken, {
      name: "IdleSwitch",
      key: "IDL",
    });
    await joinMemberViaInviteLink(service, alice.sessionToken, bob.sessionToken, workspace.id);

    const syncSession = openWorkspaceSyncSession({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      collections: [testTasksCollection],
      connectWebSocket: createMiniflareSyncConnector(service),
      fetch: createMiniflareFetch(service),
    });
    await syncSession.ready;

    const taskId = "task-gen-idle-1";
    const roomId = formatTaskDescriptionRoomId(taskId);
    await syncSession.mutate({
      mutationId: "create-gen-idle-1",
      type: "collab_test.create",
      payload: {
        id: taskId,
        title: "Idle generation switch task",
        seedMarkdown: "Steady paragraph one\n\nSteady paragraph two",
      },
    });
    syncSession.close();

    const aliceErrors: CollabSessionError[] = [];
    const aliceGens: number[] = [];
    const bobGens: number[] = [];

    const aliceClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => alice.sessionToken,
      persistence: false,
      onError: (err) => aliceErrors.push(err),
      onGenerationChange: (gen) => aliceGens.push(gen),
      connectWebSocket: createMiniflareCollabConnector(service),
    });
    const bobClient = openCollabDocument({
      workspaceId: workspace.id,
      roomId,
      serviceOrigin: service.origin.origin,
      getToken: () => bob.sessionToken,
      persistence: false,
      onGenerationChange: (gen) => bobGens.push(gen),
      connectWebSocket: createMiniflareCollabConnector(service),
    });

    try {
      await Promise.all([aliceClient.synced, bobClient.synced]);
      const initialIds = aliceClient.getBlockIds();
      expect(initialIds).toHaveLength(2);

      // Inflate history >250 KB while BOTH clients stay connected and then sit idle.
      const inflatedMarkdown = await inflateRoomHistoryPastThreshold(aliceClient, bobClient);
      const inflatedIds = aliceClient.getBlockIds();

      // Wait for the room's idle compaction alarm (1_000 ms in collab-host) to notify & close both
      // old-generation sockets and switch to gen-2.
      await expect.poll(() => aliceClient.getGeneration(), { timeout: 10_000 }).toBe(2);
      await expect.poll(() => bobClient.getGeneration(), { timeout: 10_000 }).toBe(2);
      expect(aliceGens).toContain(2);
      expect(bobGens).toContain(2);
      expect(aliceErrors.some((e) => e.code === "stale_generation")).toBe(true);

      const statsAfter = await readRoomStats(service, workspace.id, roomId);
      expect(statsAfter.generation).toBe(2);
      expect(statsAfter.stateBytes).toBeLessThan((statsAfter.lastCompactedFromBytes ?? 0) / 4);

      const metrics = await readRoomMetrics(service, workspace.id, roomId);
      expect(metrics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: "collab_room_compacted",
            fromGeneration: 1,
            toGeneration: 2,
            closedConnections: 2,
          }),
        ]),
      );

      // Both clients preserved content and blockIds cleanly.
      expect(aliceClient.getMarkdown()).toBe(inflatedMarkdown);
      expect(aliceClient.getBlockIds()).toEqual(inflatedIds);
      expect(bobClient.getBlockIds()).toEqual(inflatedIds);

      // Post-compaction edits sync cleanly with zero dangling old-clock updates or lost characters.
      aliceClient.appendParagraph("Post-compaction edit by Alice");
      await expect
        .poll(() => bobClient.getMarkdown(), { timeout: 10_000 })
        .toContain("Post-compaction edit by Alice");

      bobClient.appendParagraph("Post-compaction edit by Bob");
      await expect
        .poll(() => aliceClient.getMarkdown(), { timeout: 10_000 })
        .toContain("Post-compaction edit by Bob");

      // 512 KB cap remains enforced after compaction.
      aliceClient.appendParagraph("z".repeat(COLLAB_MAX_STATE_BYTES + 8 * 1024));
      await expect
        .poll(() => aliceErrors.find((e) => e.code === "size_limit_exceeded"), { timeout: 5_000 })
        .toMatchObject({
          code: "size_limit_exceeded",
          maxBytes: COLLAB_MAX_STATE_BYTES,
        });
    } finally {
      await aliceClient.destroy();
      await bobClient.destroy();
    }
  });
});
