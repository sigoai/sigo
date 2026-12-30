import { openNodeSqliteStore } from "@sigo/sqlite-store";
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

import {
  createIndexedDbCollabPersistence,
  bindCollabWorkspace,
  reviewCollabDraft,
  clearWorkspaceCollabStorage,
  persistLocalCollabMarkdown,
  syncOfflineCollabDocument,
  type CollabOfflineSyncResult,
} from "./client.ts";
import { flattenYDocState } from "./room-compaction.ts";
import { syncOfflineRoomState } from "./room-offline-sync.ts";
import {
  COLLAB_MAX_STATE_BYTES,
  collabRoomSyncRequestSchema,
  formatDocumentBodyRoomId,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "./schema.ts";
import { CollabRoomStorage } from "./server.ts";
import { yDocSeedTitle } from "./title-fragment.ts";

function createTestRoomHost(workspaceId: string, documentId: string) {
  const roomId = formatDocumentBodyRoomId(documentId);
  const storage = new CollabRoomStorage(openNodeSqliteStore(":memory:"));
  let doc = new Y.Doc({ gc: true });
  let generation = 1;
  let now = 1_000;
  let guest = false;

  return {
    roomId,
    storage,
    setGuest: (value: boolean) => {
      guest = value;
    },
    getDoc: () => doc,
    getGeneration: () => generation,
    compactToNextGeneration() {
      const flattened = flattenYDocState(doc);
      generation += 1;
      storage.commitGenerationCompaction({
        flattenedState: flattened.state,
        nextGeneration: generation,
        beforeBytes: flattened.beforeBytes,
        afterBytes: flattened.afterBytes,
        now: (now += 100),
      });
      const nextDoc = new Y.Doc({ gc: true });
      Y.applyUpdate(nextDoc, flattened.state);
      doc.destroy();
      doc = nextDoc;
      return generation;
    },
    async handleHttp(request: Request): Promise<Response> {
      const raw: unknown = await request.json();
      const parsed = collabRoomSyncRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const result = await syncOfflineRoomState(
        {
          getDocument: () => doc,
          collabStorage: storage,
          isPurged: () => false,
          resolveIdentity: () => ({
            workspaceId,
            roomId,
            entityType: "document",
            bodyKind: "body",
            entityId: documentId,
          }),
          admitMember: async () => ({
            allowed: true,
            role: guest ? "guest" : "member",
            displayName: "Leen",
            seedMarkdown: null,
            seedTitle: null,
          }),
          registerRoomWithWorkspace: async () => undefined,
          currentGeneration: () => generation,
          maxStateBytes: () => COLLAB_MAX_STATE_BYTES,
          now: () => (now += 100),
          scheduleAlarm: async () => undefined,
        },
        "acc-leen",
        parsed.data,
      );
      if (!result.ok) {
        const status =
          result.code === "not_found"
            ? 404
            : result.code === "read_only"
              ? 403
              : result.code === "size_limit_exceeded"
                ? 413
                : 400;
        return Response.json({ error: result.code, message: result.message }, { status });
      }
      return Response.json(result.response, { status: 200 });
    },
  };
}

describe("incremental state-vector offline collab sync & compaction replay (SIGO-800)", () => {
  it("downloads full state once, skips body payload when unchanged, and fetches only deltas when changed", async () => {
    const workspaceId = "ws-offline-sync";
    const documentId = crypto.randomUUID();
    const host = createTestRoomHost(workspaceId, documentId);
    host.storage.seedOnce(
      host.getDoc(),
      { title: "Architecture Spec", markdown: "Alpha paragraph\n\nBravo paragraph" },
      1_000,
    );

    const dbName = `sigo-collab-offline-sync-${crypto.randomUUID()}`;
    const persistence = createIndexedDbCollabPersistence(dbName);
    const responseLog: Array<Record<string, unknown>> = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const res = await host.handleHttp(req);
      const cloned = (await res.clone().json()) as Record<string, unknown>;
      responseLog.push(cloned);
      return res;
    };

    // 1. First sync (no local state): downloads initial body and persists state + generation + syncedBase.
    const first: CollabOfflineSyncResult = await syncOfflineCollabDocument({
      workspaceId,
      roomId: host.roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "tok-leen",
      persistence,
      fetchImpl,
    });
    expect(first.kind).toBe("delta");
    expect(first.changed).toBe(true);
    expect(first.generation).toBe(1);
    expect(first.title).toBe("Architecture Spec");
    expect(first.plainText).toContain("Alpha paragraph");
    expect(first.plainText).toContain("Bravo paragraph");

    const savedAfterFirst = await persistence.loadRecord!(workspaceId, host.roomId);
    expect(savedAfterFirst?.generation).toBe(1);
    expect(savedAfterFirst?.syncedBase).toBeDefined();

    // 2. Second sync with NO server changes: server returns `up_to_date` with ZERO body payload.
    const second = await syncOfflineCollabDocument({
      workspaceId,
      roomId: host.roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "tok-leen",
      persistence,
      fetchImpl,
    });
    expect(second.kind).toBe("up_to_date");
    expect(second.changed).toBe(false);
    expect(responseLog[1]).toEqual({
      kind: "up_to_date",
      changed: false,
      generation: 1,
      pushed: false,
    });
    expect("update" in (responseLog.at(1) ?? {})).toBe(false);

    // 3. Server receives a new paragraph -> third sync fetches ONLY the delta and merges cleanly.
    const fullBeforeSize = Y.encodeStateAsUpdate(host.getDoc()).byteLength;
    host.getDoc().transact(() => {
      const fragment = host.getDoc().getXmlFragment("default");
      const para = new Y.XmlElement("paragraph");
      para.setAttribute("blockId", "blk-remote-delta");
      para.insert(0, [new Y.XmlText("Charlie delta line")]);
      fragment.insert(fragment.length, [para]);
    });

    const third = await syncOfflineCollabDocument({
      workspaceId,
      roomId: host.roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "tok-leen",
      persistence,
      fetchImpl,
    });
    expect(third.kind).toBe("delta");
    expect(third.changed).toBe(true);
    expect(third.plainText).toContain("Alpha paragraph");
    expect(third.plainText).toContain("Charlie delta line");
    const deltaPayload = String(responseLog[2]?.update ?? "");
    expect(deltaPayload.length).toBeGreaterThan(0);
    // Delta should be smaller than re-downloading the entire snapshot.
    expect(Buffer.from(deltaPayload, "base64").byteLength).toBeLessThan(fullBeforeSize);
  });

  it.each(["edit", "delete"])(
    "preserves a concurrent local %s during a download",
    async (change) => {
      const workspaceId = "ws-local-change";
      const roomId = formatDocumentBodyRoomId(crypto.randomUUID());
      const persistence = createIndexedDbCollabPersistence(`sigo-collab-${crypto.randomUUID()}`);
      const state = markdownToYjsState("Before");
      await persistence.saveRecord!(workspaceId, roomId, {
        state,
        generation: 1,
        syncedBase: state,
      });
      const edited = markdownToYjsState("Unsynced edit");
      const fetchImpl: typeof fetch = async () => {
        if (change === "edit") {
          await persistence.saveRecord!(workspaceId, roomId, {
            state: edited,
            generation: 1,
            syncedBase: state,
          });
        } else {
          await persistence.deleteDocument(workspaceId, roomId);
        }
        return Response.json({
          kind: "delta",
          changed: true,
          generation: 1,
          pushed: false,
          update: Buffer.from(markdownToYjsState("Remote edit")).toString("base64"),
        });
      };

      await expect(
        syncOfflineCollabDocument({
          workspaceId,
          roomId,
          serviceOrigin: "https://api.sigo.test",
          getToken: () => "tok-leen",
          persistence,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ code: "local_change" });
      expect(await persistence.load(workspaceId, roomId)).toEqual(
        change === "edit" ? edited : null,
      );
    },
  );

  it("never persists partial state when a download is interrupted or fails", async () => {
    const workspaceId = "ws-interrupted";
    const documentId = crypto.randomUUID();
    const roomId = formatDocumentBodyRoomId(documentId);
    const dbName = `sigo-collab-interrupted-${crypto.randomUUID()}`;
    const persistence = createIndexedDbCollabPersistence(dbName);

    const abortedFetch = vi.fn<typeof fetch>(async () => {
      throw new DOMException("Network aborted mid-download", "AbortError");
    });

    await expect(
      syncOfflineCollabDocument({
        workspaceId,
        roomId,
        serviceOrigin: "https://api.sigo.test",
        getToken: () => "tok-leen",
        persistence,
        fetchImpl: abortedFetch,
      }),
    ).rejects.toThrow("Network aborted mid-download");

    expect(await persistence.loadRecord!(workspaceId, roomId)).toBeNull();
  });

  it("replays offline local edits safely via 3-way blockId diff when server compacts to a new generation", async () => {
    const workspaceId = "ws-compaction-offline";
    const documentId = crypto.randomUUID();
    const host = createTestRoomHost(workspaceId, documentId);
    host.storage.seedOnce(
      host.getDoc(),
      { title: "Original Title", markdown: "Block One\n\nBlock Two" },
      1_000,
    );

    const dbName = `sigo-collab-compaction-${crypto.randomUUID()}`;
    const persistence = createIndexedDbCollabPersistence(dbName);
    const fetchImpl: typeof fetch = (input, init) => host.handleHttp(new Request(input, init));

    // Initial gen-1 download.
    const initial = await syncOfflineCollabDocument({
      workspaceId,
      roomId: host.roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "tok-leen",
      persistence,
      fetchImpl,
    });
    expect(initial.generation).toBe(1);

    // Offline client edits ONLY Block One locally in IndexedDB (keeping syncedBase at gen-1).
    const localRecord = await persistence.loadRecord!(workspaceId, host.roomId);
    expect(localRecord).not.toBeNull();
    const offlineDoc = new Y.Doc();
    Y.applyUpdate(offlineDoc, localRecord!.state);
    offlineDoc.transact(() => {
      const frag = offlineDoc.getXmlFragment("default");
      const firstPara = frag.get(0) as Y.XmlElement;
      const text = firstPara.get(0) as Y.XmlText;
      text.insert(text.length, " offline-local-edit");
    });
    await persistence.saveRecord!(workspaceId, host.roomId, {
      state: Y.encodeStateAsUpdate(offlineDoc),
      generation: 1,
      syncedBase: localRecord!.syncedBase,
    });
    offlineDoc.destroy();

    // Meanwhile on server: compact to gen-2, and a peer edits Block Two + title!
    const nextGen = host.compactToNextGeneration();
    expect(nextGen).toBe(2);
    host.getDoc().transact(() => {
      const frag = host.getDoc().getXmlFragment("default");
      const secondPara = frag.get(1) as Y.XmlElement;
      const text = secondPara.get(0) as Y.XmlText;
      text.insert(text.length, " remote-gen2-edit");
    });
    yDocSeedTitle(host.getDoc(), "Original Title");

    // Reconnect offline sync: receives `stale_generation`, replays Block One edit onto gen-2, pushes to server!
    const synced = await syncOfflineCollabDocument({
      workspaceId,
      roomId: host.roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "tok-leen",
      persistence,
      fetchImpl,
    });
    expect(synced.kind).toBe("stale_generation_replayed");
    expect(synced.generation).toBe(2);
    expect(synced.pushed).toBe(true);
    expect(synced.plainText).toContain("Block One offline-local-edit");
    expect(synced.plainText).toContain("Block Two remote-gen2-edit");

    // Server document now has BOTH edits preserved!
    const serverMarkdown = yjsStateToMarkdown(Y.encodeStateAsUpdate(host.getDoc()));
    expect(serverMarkdown).toContain("Block One offline-local-edit");
    expect(serverMarkdown).toContain("Block Two remote-gen2-edit");

    // Subsequent sync on gen-2 is now up_to_date with zero body transfer.
    const followUp = await syncOfflineCollabDocument({
      workspaceId,
      roomId: host.roomId,
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "tok-leen",
      persistence,
      fetchImpl,
    });
    expect(followUp.kind).toBe("up_to_date");
    expect(followUp.changed).toBe(false);
    expect(followUp.generation).toBe(2);
  });
});

it("reviews an authorized draft and applies it once with current permissions and unchanged room state", async () => {
  const workspaceId = "review";
  const serviceOrigin = "https://api.sigo.test";
  const host = createTestRoomHost(workspaceId, crypto.randomUUID());
  host.storage.seedOnce(host.getDoc(), { title: "Current", markdown: "Restored" }, 1000);
  const scope = { workspaceId, serviceOrigin, accountId: "acc-leen" };
  const requests: Request[] = [];
  const options = {
    ...scope,
    roomId: host.roomId,
    getToken: () => "token",
    fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      expect(req.headers.get("x-sigo-recovery-generation")).toBe("2");
      requests.push(req.clone());
      return host.handleHttp(req);
    },
  };
  bindCollabWorkspace({ ...scope, recoveryGeneration: 1 });
  await persistLocalCollabMarkdown(workspaceId, host.roomId, "Local");
  bindCollabWorkspace({ ...scope, recoveryGeneration: 2 });
  const review = await reviewCollabDraft(options, 1);
  expect(review?.local.markdown).toContain("Local");
  expect(review?.current.markdown).toContain("Restored");
  expect(review?.proposed.markdown).toContain("Local");
  expect(requests).toHaveLength(1);
  host.getDoc().getText("concurrent").insert(0, "change");
  await expect(review!.reapply()).rejects.toThrow("400");
  const downgraded = await reviewCollabDraft(options, 1);
  host.setGuest(true);
  await expect(downgraded!.reapply()).rejects.toThrow("403");
  host.setGuest(false);
  const updated = await reviewCollabDraft(options, 1);
  await Promise.all([updated!.reapply(), updated!.reapply()]);
  expect(requests).toHaveLength(6);
  expect(await requests.at(-1)!.clone().json()).toMatchObject({
    reapply: { requestId: expect.any(String) },
  });
  await host.handleHttp(requests.at(-1)!);
  expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(host.getDoc())).match(/Local/g)).toHaveLength(1);
  await clearWorkspaceCollabStorage(workspaceId);
  expect(() => updated!.local).toThrow("revoked");
  await expect(updated!.reapply()).rejects.toBe("revoked");
  expect(await reviewCollabDraft(options, 1)).toBeNull();
});
