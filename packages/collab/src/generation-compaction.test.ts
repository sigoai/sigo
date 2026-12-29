import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import type { Connection, ConnectionContext } from "partyserver";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { COLLAB_BLOCK_ID_ATTRIBUTE, collectYDocBlockIds } from "./block-ids.ts";
import { compactRoomGeneration, flattenYDocState } from "./room-compaction.ts";
import { admitRoomConnection } from "./room-connect.ts";
import { COLLAB_HANDOFF_HEADER, type CollabConnectionState } from "./room-support.ts";
import {
  COLLAB_COMPACTION_THRESHOLD_BYTES,
  COLLAB_INITIAL_GENERATION,
  COLLAB_STALE_GENERATION_CLOSE_CODE,
  COLLAB_TITLE_XML_FRAGMENT_NAME,
  COLLAB_XML_FRAGMENT_NAME,
  type CollabRoomMetricEvent,
  type CollabWireMessage,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "./schema.ts";
import { CollabRoomStorage } from "./server.ts";

function inflateDocWithEditHistory(doc: Y.Doc, targetBytes: number): void {
  // Simulate long co-editing history across alternating clients (producing thousands of
  // fragmented 1-char Yjs Item structs + interleaved tombstones) so encoded Yjs state exceeds
  // 250 KB even though the live text is compact.
  const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  const para = new Y.XmlElement("paragraph");
  fragment.push([para]);
  para.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, "block-coedited-history");
  const text = new Y.XmlText();
  para.insert(0, [text]);

  let step = 0;
  while (Y.encodeStateAsUpdate(doc).byteLength < targetBytes) {
    for (let i = 0; i < 4_000; i += 1) {
      doc.clientID = step % 2 === 0 ? 10_001 : 10_002;
      text.insert(text.length, step % 16 === 0 ? " " : "a");
      step += 1;
    }
  }
}

describe("Y.Doc flattening and room generation compaction storage", () => {
  it("flattens an inflated >250 KB Y.Doc into a tiny fresh state while preserving content, marks, hardBreak, blockIds, and title fragment", () => {
    const doc = new Y.Doc();
    try {
      const initialMarkdown = [
        "# Architecture",
        "",
        "Paragraph with **bold**, *italic*, `code`, and [link](https://sigo.sh).",
        "",
        "- [x] Done item",
        "- [ ] Pending item",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "Line one\\",
        "Line two",
      ].join("\n");
      Y.applyUpdate(doc, markdownToYjsState(initialMarkdown));

      // Add a top-level `title` XmlFragment (used by Documents in SIGO-792).
      const titleFragment = doc.getXmlFragment(COLLAB_TITLE_XML_FRAGMENT_NAME);
      const titleText = new Y.XmlText();
      titleFragment.insert(0, [titleText]);
      titleText.insert(0, "Design Spec v1");

      // Inflate Yjs state past the 250 KB threshold with fragmented co-editing history.
      inflateDocWithEditHistory(doc, COLLAB_COMPACTION_THRESHOLD_BYTES + 16_384);
      const bloatedBytes = Y.encodeStateAsUpdate(doc).byteLength;
      expect(bloatedBytes).toBeGreaterThan(COLLAB_COMPACTION_THRESHOLD_BYTES);

      const blockIdsBefore = collectYDocBlockIds(doc);
      const jsonBefore = yXmlFragmentToProsemirrorJSON(
        doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
      );
      const markdownBefore = yjsStateToMarkdown(Y.encodeStateAsUpdate(doc));

      const flattened = flattenYDocState(doc);
      expect(flattened.beforeBytes).toBe(bloatedBytes);
      expect(flattened.afterBytes).toBeLessThan(bloatedBytes / 4);
      expect(flattened.state.byteLength).toBe(flattened.afterBytes);

      // Load flattened state into a fresh Y.Doc and verify lossless content, blockIds, and title fragment.
      const fresh = new Y.Doc();
      try {
        Y.applyUpdate(fresh, flattened.state);
        expect(
          yXmlFragmentToProsemirrorJSON(fresh.getXmlFragment(COLLAB_XML_FRAGMENT_NAME)),
        ).toEqual(jsonBefore);
        expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(fresh))).toBe(markdownBefore);
        expect(collectYDocBlockIds(fresh)).toEqual(blockIdsBefore);
        expect(fresh.share.has(COLLAB_TITLE_XML_FRAGMENT_NAME)).toBe(true);
        const freshTitle = fresh.getXmlFragment(COLLAB_TITLE_XML_FRAGMENT_NAME);
        expect(freshTitle.toString()).toContain("Design Spec v1");
      } finally {
        fresh.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it("tracks generation, compactionDirty, and state byte stats in CollabRoomStorage across reloads", () => {
    const sqlite = openNodeSqliteStore(":memory:");
    try {
      const storage = new CollabRoomStorage(sqlite);
      const doc = new Y.Doc();
      const loadedInitial = storage.loadIntoDoc(doc);
      expect(loadedInitial.generation).toBe(COLLAB_INITIAL_GENERATION);
      expect(storage.getGeneration()).toBe(1);

      const update1 = markdownToYjsState("First block\n\nSecond block");
      storage.appendUpdate({
        update: update1,
        actorAccountId: "acct-alice",
        now: 1_000,
      });
      Y.applyUpdate(doc, update1);
      const beforeIds = collectYDocBlockIds(doc);

      const statsBefore = storage.readStats(doc);
      expect(statsBefore.generation).toBe(1);
      expect(statsBefore.compactionDirty).toBe(true);
      expect(statsBefore.compactionCount).toBe(0);
      expect(statsBefore.stateBytes).toBeGreaterThan(0);

      const flattened = flattenYDocState(doc);
      const committed = storage.commitGenerationCompaction({
        flattenedState: flattened.state,
        nextGeneration: 2,
        beforeBytes: flattened.beforeBytes,
        afterBytes: flattened.afterBytes,
        now: 5_000,
      });
      expect(committed.generation).toBe(2);
      expect(committed.stateBytes).toBe(flattened.afterBytes);

      // Reload into a fresh Y.Doc: update log cleared, generation is 2, stats reflect compaction.
      const reloaded = new Y.Doc();
      const loadedAfter = storage.loadIntoDoc(reloaded);
      expect(loadedAfter.generation).toBe(2);
      expect(loadedAfter.hasPersistedState).toBe(true);
      expect(collectYDocBlockIds(reloaded)).toEqual(beforeIds);
      expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(reloaded))).toBe(
        "First block\n\nSecond block",
      );

      const statsAfter = storage.readStats(reloaded);
      expect(statsAfter.generation).toBe(2);
      expect(statsAfter.compactionDirty).toBe(false);
      expect(statsAfter.compactionCount).toBe(1);
      expect(statsAfter.lastCompactedAt).toBe(5_000);
      expect(statsAfter.lastCompactedFromBytes).toBe(flattened.beforeBytes);
      expect(statsAfter.lastCompactedToBytes).toBe(flattened.afterBytes);
      expect(statsAfter.stateBytes).toBe(flattened.afterBytes);

      doc.destroy();
      reloaded.destroy();
    } finally {
      sqlite.close();
    }
  });

  it("notifies and closes open idle sockets BEFORE swapping live Y.Doc on compaction, updates generation, and emits structured metrics", async () => {
    const sqlite = openNodeSqliteStore(":memory:");
    const doc = new Y.Doc();
    try {
      const storage = new CollabRoomStorage(sqlite);
      storage.ensureMigrated();

      Y.applyUpdate(doc, markdownToYjsState("Stable paragraph before inflation"));
      inflateDocWithEditHistory(doc, COLLAB_COMPACTION_THRESHOLD_BYTES + 8_192);
      storage.appendUpdate({
        update: Y.encodeStateAsUpdate(doc),
        actorAccountId: "acct-alice",
        now: 1_000,
      });

      const order: string[] = [];
      const sentWire: CollabWireMessage[] = [];
      const metrics: CollabRoomMetricEvent[] = [];
      let activeGen = 1;
      let connState: Record<string, unknown> = {
        accountId: "acct-alice",
        role: "member",
        generation: 1,
      };
      let connReadyState = 1;
      const idleConn = {
        id: "conn-idle",
        get readyState() {
          return connReadyState;
        },
        get state() {
          return connState;
        },
        setState(updater: (prev: unknown) => Record<string, unknown>) {
          connState = updater(connState);
        },
        close(code?: number, reason?: string) {
          connReadyState = 3;
          order.push(`close:${String(code)}:${String(reason)}`);
        },
      } as unknown as Connection;

      const result = await compactRoomGeneration(
        {
          getDocument: () => doc,
          isPurged: () => false,
          loadCommentPositions: async () => null,
          collabStorage: storage,
          resolveIdentity: () => ({
            workspaceId: "ws-1",
            roomId: "task-description:t-1",
            entityType: "task",
            bodyKind: "description",
            entityId: "t-1",
          }),
          currentGeneration: () => activeGen,
          maxStateBytes: () => 512 * 1024,
          compactionThresholdBytes: () => COLLAB_COMPACTION_THRESHOLD_BYTES,
          getConnections: () => [idleConn],
          sendWireMessage: (_conn, msg) => {
            sentWire.push(msg);
            order.push(`wire:${msg.type === "error" ? msg.code : msg.type}`);
          },
          replaceLiveDocument: (_flattened, nextGen) => {
            activeGen = nextGen;
            order.push(`replace:${String(nextGen)}`);
          },
          setRoomGeneration: async (_id, gen) => {
            order.push(`ws_rooms_gen:${String(gen)}`);
          },
          setRoomOpenState: async (_id, open) => {
            order.push(`ws_rooms_open:${String(open)}`);
          },
          reportRoomMetrics: (event) => {
            metrics.push(event);
          },
        },
        10_000,
      );

      expect(result.compacted).toBe(true);
      expect(result.generation).toBe(2);
      expect(result.closedConnections).toBe(1);
      expect(result.afterBytes).toBeLessThan(result.beforeBytes / 4);
      // Socket notification & close MUST happen strictly BEFORE live Y.Doc swap!
      expect(order).toEqual([
        "wire:stale_generation",
        `close:${String(COLLAB_STALE_GENERATION_CLOSE_CODE)}:stale_generation`,
        "replace:2",
        "ws_rooms_gen:2",
        "ws_rooms_open:false",
      ]);
      expect(sentWire).toEqual([
        expect.objectContaining({
          type: "error",
          code: "stale_generation",
          generation: 2,
        }),
      ]);
      expect(connState["staleGeneration"]).toBe(true);
      expect(metrics).toEqual([
        expect.objectContaining({
          event: "collab_room_compacted",
          fromGeneration: 1,
          toGeneration: 2,
          closedConnections: 1,
        }),
      ]);
    } finally {
      doc.destroy();
      sqlite.close();
    }
  });

  it("rejects stale ?generation=1 on connect with stale_generation + 4409 and admits matching generation", () => {
    const handoffs = new Map<string, CollabConnectionState>([
      ["h-stale", { accountId: "acct-alice", role: "member", requestedGeneration: 1 }],
      ["h-fresh", { accountId: "acct-alice", role: "member", requestedGeneration: 2 }],
    ]);

    const runAdmit = (handoffId: string) => {
      const wire: CollabWireMessage[] = [];
      const closes: Array<{ code?: number | undefined; reason?: string | undefined }> = [];
      let state: Record<string, unknown> = {};
      const conn = {
        id: `conn-${handoffId}`,
        get state() {
          return state;
        },
        setState(updater: (prev: unknown) => Record<string, unknown>) {
          state = updater(state);
        },
        close(code?: number, reason?: string) {
          closes.push({ code, reason });
        },
      } as unknown as Connection;
      const ctx: ConnectionContext = {
        request: new Request("https://api.sigo.test/room", {
          headers: { [COLLAB_HANDOFF_HEADER]: handoffId },
        }),
      };
      const admitted = admitRoomConnection(
        {
          pendingHandoffs: handoffs,
          currentGeneration: () => 2,
          getConnections: () => [],
          sendWireMessage: (_c, m) => wire.push(m),
        },
        conn,
        ctx,
      );
      return { admitted, wire, closes, state };
    };

    const stale = runAdmit("h-stale");
    expect(stale.admitted).toBe(false);
    expect(stale.wire).toEqual([
      expect.objectContaining({ type: "error", code: "stale_generation", generation: 2 }),
    ]);
    expect(stale.closes).toEqual([
      { code: COLLAB_STALE_GENERATION_CLOSE_CODE, reason: "stale_generation" },
    ]);

    const fresh = runAdmit("h-fresh");
    expect(fresh.admitted).toBe(true);
    expect(fresh.wire).toEqual([{ type: "generation", generation: 2 }]);
    expect(fresh.closes).toEqual([]);
    expect(fresh.state["generation"]).toBe(2);
  });
});
