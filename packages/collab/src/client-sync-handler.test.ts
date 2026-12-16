import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { describe, expect, it, vi } from "vitest";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { MESSAGE_SYNC } from "./client-support.ts";
import { createSocketMessageDispatcher } from "./client-sync-handler.ts";

describe("createSocketMessageDispatcher", () => {
  it("flushes local edits made between SyncStep1 and SyncStep2 so no Yjs clock gap stalls peers", () => {
    const activeDoc = new Y.Doc();
    const syncedBaseDoc = new Y.Doc();
    const serverDoc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(activeDoc);

    const activeText = activeDoc.getText("content");
    activeText.insert(0, "Block");

    const applyClientFrameToServer = (payload: Uint8Array) => {
      const decoder = decoding.createDecoder(payload);
      expect(decoding.readVarUint(decoder)).toBe(MESSAGE_SYNC);
      const replyEncoder = encoding.createEncoder();
      syncProtocol.readSyncMessage(decoder, replyEncoder, serverDoc, null);
    };

    let synced = false;
    const dispatcher = createSocketMessageDispatcher(
      {
        handleServerWireMessage: vi.fn(),
        getActiveDoc: () => activeDoc,
        getSyncedBaseDoc: () => syncedBaseDoc,
        getActiveAwareness: () => awareness,
        isRecovering: () => false,
        sendPayload: (payload) => {
          applyClientFrameToServer(payload);
          return true;
        },
        schedulePersist: vi.fn(),
        markSynced: () => {
          synced = true;
        },
        finishGenerationRecovery: vi.fn(),
      },
      false,
    );

    // 1. Server sends SyncStep1 (empty state vector); client replies with SyncStep2 ("Block").
    const step1 = encoding.createEncoder();
    encoding.writeVarUint(step1, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(step1, serverDoc);
    dispatcher.handleMessage(encoding.toUint8Array(step1));
    expect(serverDoc.getText("content").toString()).toBe("Block");
    expect(synced).toBe(false);

    // 2. Local user types while still waiting for server's SyncStep2 (`synced === false`, so live updates are not sent yet).
    activeText.insert(activeText.length, " Handle");

    // 3. Server's SyncStep2 arrives: dispatcher must flush the in-flight local diff before marking synced.
    const step2 = encoding.createEncoder();
    encoding.writeVarUint(step2, MESSAGE_SYNC);
    syncProtocol.writeSyncStep2(step2, serverDoc);
    dispatcher.handleMessage(encoding.toUint8Array(step2));
    expect(synced).toBe(true);
    expect(serverDoc.getText("content").toString()).toBe("Block Handle");

    // 4. Subsequent live updates apply cleanly without getting stuck in pendingStructs.
    const onUpdate = (update: Uint8Array) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      applyClientFrameToServer(encoding.toUint8Array(encoder));
    };
    activeDoc.on("update", onUpdate);
    activeText.insert(activeText.length, " Runbook");
    activeDoc.off("update", onUpdate);

    expect(serverDoc.getText("content").toString()).toBe("Block Handle Runbook");
    expect(syncedBaseDoc.getText("content").toString()).toBe("Block Handle");

    dispatcher.cleanup();
    awareness.destroy();
    activeDoc.destroy();
    syncedBaseDoc.destroy();
    serverDoc.destroy();
  });
});
