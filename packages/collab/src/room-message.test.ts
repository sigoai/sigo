import { openNodeSqliteStore } from "@sigo/sqlite-store";
import * as encoding from "lib0/encoding";
import type { Connection } from "partyserver";
import { describe, expect, it } from "vitest";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { COLLAB_BLOCK_ID_ATTRIBUTE, collectYDocBlockIds } from "./block-ids.ts";
import { handleRoomMessage } from "./room-message.ts";
import { MESSAGE_SYNC } from "./room-support.ts";
import { COLLAB_MAX_STATE_BYTES, COLLAB_XML_FRAGMENT_NAME, yjsStateToMarkdown } from "./schema.ts";
import { CollabRoomStorage } from "./server.ts";

function encodeSyncUpdateFrame(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

function makeConnection(id: string, accountId: string): Connection {
  return {
    id,
    state: { accountId, role: "member", displayName: accountId },
    send() {},
  } as unknown as Connection;
}

describe("handleRoomMessage blockId uniqueness enforcement", () => {
  it("normalizes duplicate blockIds from concurrent clients, persists fixup before broadcast, and converges both peers", () => {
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
        document: roomDoc,
        collabStorage: storage,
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
      pB.insert(0, [new Y.XmlText("Bob block")]);
      peerB.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).insert(0, [pB]);
      const updateB = Y.encodeStateAsUpdate(peerB);

      handleRoomMessage(host, connA, encodeSyncUpdateFrame(updateA), () => {});
      handleRoomMessage(host, connB, encodeSyncUpdateFrame(updateB), () => {});

      // Room and both peers converge on 2 blocks with distinct blockIds and all text preserved.
      const roomIds = collectYDocBlockIds(roomDoc);
      expect(roomIds).toHaveLength(2);
      expect(new Set(roomIds).size).toBe(2);
      expect(collectYDocBlockIds(peerA)).toEqual(roomIds);
      expect(collectYDocBlockIds(peerB)).toEqual(roomIds);
      expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(roomDoc))).toContain("Alice block");
      expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(roomDoc))).toContain("Bob block");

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
  });
});
