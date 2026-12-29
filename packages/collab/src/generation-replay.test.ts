import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";

import { COLLAB_BLOCK_ID_ATTRIBUTE, collectYDocBlockIds } from "./block-ids.ts";
import { replayGenerationDiff } from "./client-generation-replay.ts";
import { clearAllCollabStorage, createIndexedDbCollabPersistence } from "./client-persistence.ts";
import { flattenYDocState } from "./room-compaction.ts";
import {
  COLLAB_TITLE_XML_FRAGMENT_NAME,
  COLLAB_XML_FRAGMENT_NAME,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "./schema.ts";

afterEach(async () => {
  await clearAllCollabStorage();
});

function setParagraphTextByBlockId(doc: Y.Doc, blockId: string, nextText: string): void {
  const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  for (const child of fragment.toArray()) {
    if (
      child instanceof Y.XmlElement &&
      child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === blockId
    ) {
      doc.transact(() => {
        if (child.length > 0) child.delete(0, child.length);
        const xmlText = new Y.XmlText();
        child.insert(0, [xmlText]);
        xmlText.insert(0, nextText);
      });
      return;
    }
  }
  throw new Error(`Block not found: ${blockId}`);
}

function deleteBlockById(doc: Y.Doc, blockId: string): void {
  const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  const children = fragment.toArray();
  const idx = children.findIndex(
    (child) =>
      child instanceof Y.XmlElement && child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === blockId,
  );
  if (idx < 0) throw new Error(`Block not found: ${blockId}`);
  doc.transact(() => {
    fragment.delete(idx, 1);
  });
}

function insertParagraphAfterBlockId(
  doc: Y.Doc,
  afterBlockId: string,
  newBlockId: string,
  text: string,
): void {
  const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  const children = fragment.toArray();
  const idx = children.findIndex(
    (child) =>
      child instanceof Y.XmlElement &&
      child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === afterBlockId,
  );
  if (idx < 0) throw new Error(`Block not found: ${afterBlockId}`);
  doc.transact(() => {
    const para = new Y.XmlElement("paragraph");
    fragment.insert(idx + 1, [para]);
    para.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, newBlockId);
    const xmlText = new Y.XmlText();
    para.insert(0, [xmlText]);
    xmlText.insert(0, text);
  });
}

function setTitleText(doc: Y.Doc, nextTitle: string): void {
  const title = doc.getXmlFragment(COLLAB_TITLE_XML_FRAGMENT_NAME);
  doc.transact(() => {
    if (title.length > 0) title.delete(0, title.length);
    const xmlText = new Y.XmlText();
    title.insert(0, [xmlText]);
    xmlText.insert(0, nextTitle);
  });
}

function readTitleText(doc: Y.Doc): string {
  if (!doc.share.has(COLLAB_TITLE_XML_FRAGMENT_NAME)) return "";
  const title = doc.getXmlFragment(COLLAB_TITLE_XML_FRAGMENT_NAME);
  return title
    .toArray()
    .map((child) => (child instanceof Y.XmlText ? String(child.toString()) : child.toString()))
    .join("");
}

describe("client persistence generation/syncedBase and 3-way blockId replay", () => {
  it("persists state, generation, and syncedBase in IndexedDB while preserving load/save compatibility", async () => {
    const persistence = createIndexedDbCollabPersistence();
    const state = markdownToYjsState("Local edited body");
    const syncedBase = markdownToYjsState("Last synced base");

    await persistence.saveRecord!("ws-gen-1", "task-description:t-1", {
      state,
      generation: 3,
      syncedBase,
    });

    const record = await persistence.loadRecord!("ws-gen-1", "task-description:t-1");
    expect(record).not.toBeNull();
    expect(record?.generation).toBe(3);
    expect(record?.state).toEqual(state);
    expect(record?.syncedBase).toEqual(syncedBase);

    // Legacy `load` still returns the raw state bytes.
    expect(await persistence.load("ws-gen-1", "task-description:t-1")).toEqual(state);
  });

  it("replays only locally modified, added, and deleted blocks onto compacted gen-2 without overwriting peers' edits on untouched blocks", () => {
    const baseDoc = new Y.Doc();
    const localDoc = new Y.Doc();
    const serverGen2Doc = new Y.Doc();
    try {
      const initial = markdownToYjsState("Alpha\n\nBravo\n\nCharlie");
      Y.applyUpdate(baseDoc, initial);
      Y.applyUpdate(localDoc, initial);
      // Server compacts gen-1 -> gen-2.
      const flattened = flattenYDocState(baseDoc);
      Y.applyUpdate(serverGen2Doc, flattened.state);

      const [idAlpha, idBravo, idCharlie] = collectYDocBlockIds(baseDoc);
      if (!idAlpha || !idBravo || !idCharlie) throw new Error("Expected 3 initial blockIds");

      // Offline client modifies Alpha, inserts Delta right after Alpha, and deletes Charlie.
      // Offline client does NOT touch Bravo.
      setParagraphTextByBlockId(localDoc, idAlpha, "Alpha offline edit");
      insertParagraphAfterBlockId(localDoc, idAlpha, "block-delta-local", "Delta added offline");
      deleteBlockById(localDoc, idCharlie);

      // Peer on gen-2 edits Bravo and adds Echo at the end.
      setParagraphTextByBlockId(serverGen2Doc, idBravo, "Bravo edited on gen-2");
      insertParagraphAfterBlockId(serverGen2Doc, idCharlie, "block-echo-peer", "Echo from peer");

      const result = replayGenerationDiff({
        baseState: Y.encodeStateAsUpdate(baseDoc),
        localState: Y.encodeStateAsUpdate(localDoc),
        targetDoc: serverGen2Doc,
      });

      expect(result.applied).toBe(true);
      const mergedMarkdown = yjsStateToMarkdown(Y.encodeStateAsUpdate(serverGen2Doc));
      expect(mergedMarkdown).toBe(
        [
          "Alpha offline edit",
          "Delta added offline",
          "Bravo edited on gen-2",
          "Echo from peer",
        ].join("\n\n"),
      );

      const finalIds = collectYDocBlockIds(serverGen2Doc);
      expect(finalIds).toEqual([idAlpha, "block-delta-local", idBravo, "block-echo-peer"]);
      expect(new Set(finalIds).size).toBe(finalIds.length);
    } finally {
      baseDoc.destroy();
      localDoc.destroy();
      serverGen2Doc.destroy();
    }
  });

  it("keeps the peer's pasted ID when an offline paste collides after compaction", () => {
    const local = new Y.Doc();
    const remote = new Y.Doc();
    try {
      const baseState = markdownToYjsState("Start");
      Y.applyUpdate(local, baseState);
      Y.applyUpdate(remote, flattenYDocState(local).state);
      const [start] = collectYDocBlockIds(local);
      if (!start) throw new Error("Missing first block");
      insertParagraphAfterBlockId(local, start, "pasted-id", "Offline");
      insertParagraphAfterBlockId(remote, start, "pasted-id", "Online");
      replayGenerationDiff({
        baseState,
        localState: Y.encodeStateAsUpdate(local),
        targetDoc: remote,
      });
      expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(remote))).toBe("Start\n\nOnline\n\nOffline");
      const ids = collectYDocBlockIds(remote);
      expect(ids).toEqual([start, "pasted-id", expect.any(String)]);
      expect(new Set(ids).size).toBe(3);
    } finally {
      local.destroy();
      remote.destroy();
    }
  });

  it("preserves both contents with unique blockIds when the same block is edited concurrently on both sides", () => {
    const baseDoc = new Y.Doc();
    const localDoc = new Y.Doc();
    const serverGen2Doc = new Y.Doc();
    try {
      const initial = markdownToYjsState("Shared block\n\nOther block");
      Y.applyUpdate(baseDoc, initial);
      Y.applyUpdate(localDoc, initial);
      Y.applyUpdate(serverGen2Doc, flattenYDocState(baseDoc).state);

      const [idShared, idOther] = collectYDocBlockIds(baseDoc);
      if (!idShared || !idOther) throw new Error("Expected 2 initial blockIds");

      // Both sides edit `idShared`; peer also edits untouched `idOther`.
      setParagraphTextByBlockId(localDoc, idShared, "Shared edited offline by Alice");
      setParagraphTextByBlockId(serverGen2Doc, idShared, "Shared edited on gen-2 by Bob");
      setParagraphTextByBlockId(serverGen2Doc, idOther, "Other edited on gen-2 by Bob");

      const result = replayGenerationDiff({
        baseState: Y.encodeStateAsUpdate(baseDoc),
        localState: Y.encodeStateAsUpdate(localDoc),
        targetDoc: serverGen2Doc,
      });

      expect(result.applied).toBe(true);
      const mergedMarkdown = yjsStateToMarkdown(Y.encodeStateAsUpdate(serverGen2Doc));
      expect(mergedMarkdown).toContain("Shared edited on gen-2 by Bob");
      expect(mergedMarkdown).toContain("Shared edited offline by Alice");
      expect(mergedMarkdown).toContain("Other edited on gen-2 by Bob");

      const ids = collectYDocBlockIds(serverGen2Doc);
      expect(ids).toHaveLength(3);
      expect(new Set(ids).size).toBe(3);
    } finally {
      baseDoc.destroy();
      localDoc.destroy();
      serverGen2Doc.destroy();
    }
  });

  it("preserves remote edit when local deleted the same block, and preserves local edit when remote deleted the block", () => {
    const baseDoc = new Y.Doc();
    const localDoc = new Y.Doc();
    const serverGen2Doc = new Y.Doc();
    try {
      const initial = markdownToYjsState("Keep me\n\nDelete vs edit\n\nEdit vs delete");
      Y.applyUpdate(baseDoc, initial);
      Y.applyUpdate(localDoc, initial);
      Y.applyUpdate(serverGen2Doc, flattenYDocState(baseDoc).state);

      const [, idDeleteVsEdit, idEditVsDelete] = collectYDocBlockIds(baseDoc);
      if (!idDeleteVsEdit || !idEditVsDelete) throw new Error("Expected 3 initial blockIds");

      // Local deletes block 2, edits block 3.
      deleteBlockById(localDoc, idDeleteVsEdit);
      setParagraphTextByBlockId(localDoc, idEditVsDelete, "Local rescued edit");

      // Remote edits block 2, deletes block 3.
      setParagraphTextByBlockId(serverGen2Doc, idDeleteVsEdit, "Remote kept edit");
      deleteBlockById(serverGen2Doc, idEditVsDelete);

      const result = replayGenerationDiff({
        baseState: Y.encodeStateAsUpdate(baseDoc),
        localState: Y.encodeStateAsUpdate(localDoc),
        targetDoc: serverGen2Doc,
      });

      expect(result.applied).toBe(true);
      const mergedMarkdown = yjsStateToMarkdown(Y.encodeStateAsUpdate(serverGen2Doc));
      expect(mergedMarkdown).toContain("Keep me");
      expect(mergedMarkdown).toContain("Remote kept edit");
      expect(mergedMarkdown).toContain("Local rescued edit");

      const ids = collectYDocBlockIds(serverGen2Doc);
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      baseDoc.destroy();
      localDoc.destroy();
      serverGen2Doc.destroy();
    }
  });

  it("replays title fragment changes and preserves both titles on concurrent edits", () => {
    // 1. Local edits title, remote untouched -> applies local title.
    const base1 = new Y.Doc();
    const local1 = new Y.Doc();
    const target1 = new Y.Doc();
    try {
      Y.applyUpdate(base1, markdownToYjsState("Body"));
      setTitleText(base1, "Original Title");
      Y.applyUpdate(local1, Y.encodeStateAsUpdate(base1));
      Y.applyUpdate(target1, flattenYDocState(base1).state);

      setTitleText(local1, "Offline Title");
      const res1 = replayGenerationDiff({
        baseState: Y.encodeStateAsUpdate(base1),
        localState: Y.encodeStateAsUpdate(local1),
        targetDoc: target1,
      });
      expect(res1.applied).toBe(true);
      expect(readTitleText(target1)).toBe("Offline Title");
    } finally {
      base1.destroy();
      local1.destroy();
      target1.destroy();
    }

    // 2. Both sides edit title concurrently -> preserves both contents.
    const base2 = new Y.Doc();
    const local2 = new Y.Doc();
    const target2 = new Y.Doc();
    try {
      Y.applyUpdate(base2, markdownToYjsState("Body"));
      setTitleText(base2, "Original Title");
      Y.applyUpdate(local2, Y.encodeStateAsUpdate(base2));
      Y.applyUpdate(target2, flattenYDocState(base2).state);

      setTitleText(local2, "Alice Title");
      setTitleText(target2, "Bob Title");
      const res2 = replayGenerationDiff({
        baseState: Y.encodeStateAsUpdate(base2),
        localState: Y.encodeStateAsUpdate(local2),
        targetDoc: target2,
      });
      expect(res2.applied).toBe(true);
      expect(readTitleText(target2)).toContain("Bob Title");
      expect(readTitleText(target2)).toContain("Alice Title");
    } finally {
      base2.destroy();
      local2.destroy();
      target2.destroy();
    }
  });

  it("is a no-op when local state has no unsynced changes relative to syncedBase", () => {
    const baseDoc = new Y.Doc();
    const targetDoc = new Y.Doc();
    try {
      Y.applyUpdate(baseDoc, markdownToYjsState("Alpha\n\nBravo"));
      Y.applyUpdate(targetDoc, flattenYDocState(baseDoc).state);
      const [, idBravo] = collectYDocBlockIds(baseDoc);
      if (!idBravo) throw new Error("Expected 2 initial blockIds");
      setParagraphTextByBlockId(targetDoc, idBravo, "Bravo updated on gen-2");

      const beforeTargetState = Y.encodeStateAsUpdate(targetDoc);
      const res = replayGenerationDiff({
        baseState: Y.encodeStateAsUpdate(baseDoc),
        localState: Y.encodeStateAsUpdate(baseDoc),
        targetDoc,
      });
      expect(res.applied).toBe(false);
      expect(Y.encodeStateAsUpdate(targetDoc)).toEqual(beforeTargetState);
    } finally {
      baseDoc.destroy();
      targetDoc.destroy();
    }
  });

  it("preserves inline mention chips and embedded Y.XmlText nodes during stale_generation replay", () => {
    const baseDoc = new Y.Doc();
    const localDoc = new Y.Doc();
    const serverGen2Doc = new Y.Doc();
    try {
      const initial = markdownToYjsState("Intro\n\nTarget block");
      Y.applyUpdate(baseDoc, initial);
      Y.applyUpdate(localDoc, initial);
      Y.applyUpdate(serverGen2Doc, flattenYDocState(baseDoc).state);

      const [idIntro, idTarget] = collectYDocBlockIds(baseDoc);
      if (!idIntro || !idTarget) throw new Error("Expected 2 initial blockIds");

      // 1. Offline edit replaces target block with real y-prosemirror inline mention chips.
      const mentionSourceDoc = new Y.Doc();
      try {
        Y.applyUpdate(
          mentionSourceDoc,
          markdownToYjsState(
            "Owner: [@Mei](sigo://member/acc-mei) and [Checkout runbook](sigo://document/doc-7).",
          ),
        );
        const sourceParagraph = mentionSourceDoc
          .getXmlFragment(COLLAB_XML_FRAGMENT_NAME)
          .toArray()[0];
        if (!(sourceParagraph instanceof Y.XmlElement)) {
          throw new Error("Expected mention paragraph");
        }
        const localFragment = localDoc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
        const findBlock = (fragment: Y.XmlFragment, blockId: string) =>
          fragment
            .toArray()
            .find(
              (child): child is Y.XmlElement =>
                child instanceof Y.XmlElement &&
                child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === blockId,
            );
        const targetIdx = localFragment
          .toArray()
          .findIndex(
            (child) =>
              child instanceof Y.XmlElement &&
              child.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE) === idTarget,
          );
        if (targetIdx < 0) throw new Error("Expected target paragraph");

        localDoc.transact(() => {
          localFragment.delete(targetIdx, 1);
          const nextPara = sourceParagraph.clone();
          nextPara.setAttribute(COLLAB_BLOCK_ID_ATTRIBUTE, idTarget);
          localFragment.insert(targetIdx, [nextPara]);
        });

        const res = replayGenerationDiff({
          baseState: Y.encodeStateAsUpdate(baseDoc),
          localState: Y.encodeStateAsUpdate(localDoc),
          targetDoc: serverGen2Doc,
        });
        expect(res.applied).toBe(true);

        const mergedMarkdown = yjsStateToMarkdown(Y.encodeStateAsUpdate(serverGen2Doc));
        expect(mergedMarkdown).toContain("[@Mei](sigo://member/acc-mei)");
        expect(mergedMarkdown).toContain("[Checkout runbook](sigo://document/doc-7)");

        // 2. Embedded Y.XmlText inside Y.XmlText also survives generation replay without stack overflow or drop.
        const embedBase = new Y.Doc();
        const embedLocal = new Y.Doc();
        const embedTarget = new Y.Doc();
        try {
          Y.applyUpdate(embedBase, initial);
          Y.applyUpdate(embedLocal, initial);
          Y.applyUpdate(embedTarget, flattenYDocState(embedBase).state);

          const embedIntro = findBlock(
            embedLocal.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
            idIntro,
          );
          if (!embedIntro) throw new Error("Expected intro paragraph");
          embedLocal.transact(() => {
            if (embedIntro.length > 0) embedIntro.delete(0, embedIntro.length);
            const xmlText = new Y.XmlText();
            embedIntro.insert(0, [xmlText]);
            const nestedEmbed = new Y.XmlText();
            nestedEmbed.insert(0, "nested-embed-text");
            xmlText.applyDelta([
              { insert: "Before " },
              { insert: nestedEmbed as unknown as Record<string, unknown> },
            ]);
          });

          const embedRes = replayGenerationDiff({
            baseState: Y.encodeStateAsUpdate(embedBase),
            localState: Y.encodeStateAsUpdate(embedLocal),
            targetDoc: embedTarget,
          });
          expect(embedRes.applied).toBe(true);

          const replayedIntro = findBlock(
            embedTarget.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
            idIntro,
          );
          const replayedXmlText = replayedIntro?.toArray()[0];
          expect(replayedXmlText).toBeInstanceOf(Y.XmlText);
          const delta = (replayedXmlText as Y.XmlText).toDelta() as Array<{
            readonly insert?: unknown;
          }>;
          const nestedTextOp = delta.find((op) => op.insert instanceof Y.XmlText);
          expect(nestedTextOp).toBeDefined();
          expect((nestedTextOp?.insert as Y.XmlText).toString()).toBe("nested-embed-text");
        } finally {
          embedBase.destroy();
          embedLocal.destroy();
          embedTarget.destroy();
        }
      } finally {
        mentionSourceDoc.destroy();
      }
    } finally {
      baseDoc.destroy();
      localDoc.destroy();
      serverGen2Doc.destroy();
    }
  });
});
