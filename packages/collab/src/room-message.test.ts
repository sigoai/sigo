import { openNodeSqliteStore } from "@sigo/sqlite-store";
import * as encoding from "lib0/encoding";
import type { Connection } from "partyserver";
import { describe, expect, it } from "vitest";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { COLLAB_BLOCK_ID_ATTRIBUTE, collectYDocBlockIds } from "./block-ids.ts";
import { handleRoomMessage } from "./room-message.ts";
import { MESSAGE_SYNC } from "./room-support.ts";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_STALE_GENERATION_CLOSE_CODE,
  COLLAB_XML_FRAGMENT_NAME,
  type CollabWireMessage,
  yjsStateToMarkdown,
} from "./schema.ts";
import { CollabRoomStorage } from "./server.ts";

function encodeSyncUpdateFrame(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

function makeConnection(
  id: string,
  accountId: string,
  extra?: {
    readonly generation?: number;
    readonly onClose?: (code?: number, reason?: string) => void;
  },
): Connection {
  return {
    id,
    state: {
      accountId,
      role: "member",
      displayName: accountId,
      ...(extra?.generation !== undefined && { generation: extra.generation }),
    },
    send() {},
    close(code?: number, reason?: string) {
      extra?.onClose?.(code, reason);
    },
  } as unknown as Connection;
}

describe("handleRoomMessage blockId uniqueness enforcement", () => {
  it.each(["Bob block", "Alice block"])(
    "normalizes duplicate blockIds from concurrent clients pasting %s and persists the converged result",
    (secondText) => {
      const sqlite = openNodeSqliteStore(":memory:");
      const roomDoc = new Y.Doc();
      const peerA = new Y.Doc();
      const peerB = new Y.Doc();
      try {
        const storage = new CollabRoomStorage(sqlite);
        storage.ensureMigrated();

        // Mirror YServer's broadcast listener: every update applied to roomDoc goes to both peers.
        roomDoc.on("update", (update: Uint8Array) => {
          Y.applyUpdate(peerA, update);
          Y.applyUpdate(peerB, update);
        });

        const host = {
          getDocument: () => roomDoc,
          collabStorage: storage,
          currentGeneration: () => 1,
          isReadOnly: () => false,
          sendWireMessage: () => {},
          maxStateBytes: () => COLLAB_MAX_STATE_BYTES,
          now: () => 1_000,
          scheduleAlarm: () => Promise.resolve(),
        };

        const connA = makeConnection("conn-a", "acct-alice");
        const connB = makeConnection("conn-b", "acct-bob");

        // Both peers concurrently create a paragraph with the exact same blockId "collide-id".
        const pA = new Y.XmlElement("paragraph");
        pA.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, "collide-id");
        pA.insert(0, [new Y.XmlText("Alice block")]);
        peerA.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).insert(0, [pA]);
        const updateA = Y.encodeStateAsUpdate(peerA);

        const pB = new Y.XmlElement("paragraph");
        pB.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, "collide-id");
        pB.insert(0, [new Y.XmlText(secondText)]);
        peerB.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).insert(0, [pB]);
        const updateB = Y.encodeStateAsUpdate(peerB);

        void handleRoomMessage(host, connA, encodeSyncUpdateFrame(updateA), () => {});
        void handleRoomMessage(host, connB, encodeSyncUpdateFrame(updateB), () => {});

        // Room and both peers converge on 2 blocks with distinct blockIds and all text preserved.
        const roomIds = collectYDocBlockIds(roomDoc);
        expect(roomIds).toHaveLength(2);
        expect(new Set(roomIds).size).toBe(2);
        expect(collectYDocBlockIds(peerA)).toEqual(roomIds);
        expect(collectYDocBlockIds(peerB)).toEqual(roomIds);
        expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(roomDoc)).split("\n\n").sort()).toEqual([
          "Alice block",
          secondText,
        ]);

        // Reloading from SQLite reproduces the exact normalized unique blockIds.
        const restored = new Y.Doc();
        try {
          storage.loadIntoDoc(restored);
          expect(collectYDocBlockIds(restored)).toEqual(roomIds);
        } finally {
          restored.destroy();
        }
      } finally {
        peerA.destroy();
        peerB.destroy();
        roomDoc.destroy();
        sqlite.close();
      }
    },
  );

  it("rejects sync updates from a stale-generation socket with stale_generation + reconnectable close code without mutating Y.Doc", () => {
    const sqlite = openNodeSqliteStore(":memory:");
    const roomDoc = new Y.Doc();
    const stalePeer = new Y.Doc();
    try {
      const storage = new CollabRoomStorage(sqlite);
      storage.ensureMigrated();

      const sentWire: CollabWireMessage[] = [];
      const closedCalls: Array<{ code?: number | undefined; reason?: string | undefined }> = [];
      const staleConn = makeConnection("conn-stale", "acct-alice", {
        generation: 1,
        onClose: (code, reason) => closedCalls.push({ code, reason }),
      });

      const host = {
        getDocument: () => roomDoc,
        collabStorage: storage,
        currentGeneration: () => 2,
        isReadOnly: () => false,
        sendWireMessage: (_conn: Connection, message: CollabWireMessage) => {
          sentWire.push(message);
        },
        maxStateBytes: () => COLLAB_MAX_STATE_BYTES,
        now: () => 2_000,
        scheduleAlarm: () => Promise.resolve(),
      };

      const p = new Y.XmlElement("paragraph");
      p.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, "stale-block");
      p.insert(0, [new Y.XmlText("Should never enter gen-2")]);
      stalePeer.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).insert(0, [p]);

      void handleRoomMessage(
        host,
        staleConn,
        encodeSyncUpdateFrame(Y.encodeStateAsUpdate(stalePeer)),
        () => {},
      );

      expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(roomDoc))).toBe("");
      expect(sentWire).toEqual([
        expect.objectContaining({
          type: "error",
          code: "stale_generation",
          generation: 2,
        }),
      ]);
      expect(closedCalls).toEqual([
        { code: COLLAB_STALE_GENERATION_CLOSE_CODE, reason: "stale_generation" },
      ]);
    } finally {
      stalePeer.destroy();
      roomDoc.destroy();
      sqlite.close();
    }
  });
});
