import type { JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import {
  yXmlFragmentToProsemirrorJSON,
  prosemirrorJSONToYXmlFragment,
  updateYFragment,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { isValidBlockId } from "./block-ids.ts";
import {
  COLLAB_XML_FRAGMENT_NAME,
  getCollabProseMirrorSchema,
  collabRevisionBodySchema,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "./schema.ts";
import { yDocReadTitle, yDocSetTitle } from "./title-fragment.ts";

type Content = Pick<CollabRevisionDetail, "body" | "title">;
function readBody(doc: Y.Doc): Node {
  const fragment = doc.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
  // The editor binding may repair adjacent text nodes. Reading must never mutate the live document.
  return parseBody(fragment.length ? yXmlFragmentToProsemirrorJSON(fragment) : { type: "doc" });
}

export function revisionContent(doc: Y.Doc, document: boolean): Content {
  const body = readBody(doc).toJSON();
  // ProseMirror attributes have a null prototype. RPC accepts only plain JSON objects.
  return {
    body: collabRevisionBodySchema.parse(JSON.parse(JSON.stringify(body))),
    title: document ? yDocReadTitle(doc) : null,
  };
}

function blockId(node: Node): string {
  const id: unknown = node.attrs["blockId"];
  if (!isValidBlockId(id)) throw new Error("Revision block has no ID.");
  return id;
}

function parseBody(body: JSONContent): Node {
  const doc = getCollabProseMirrorSchema().nodeFromJSON(body);
  if (doc.childCount) doc.check();
  if (doc.type.name !== "doc" || new Set(doc.children.map(blockId)).size !== doc.childCount)
    throw new Error("Invalid revision body.");
  return doc;
}

export function revisionChanges(
  previous: Content,
  next: Content,
): NonNullable<CollabRevisionSummary["changes"]> {
  const prior = parseBody(previous.body);
  const byId = new Map(prior.children.map((node, index) => [blockId(node), { node, index }]));
  let added = 0,
    modified = 0,
    last = -1,
    moved = false;
  const target = parseBody(next.body);
  for (const node of target.children) {
    const old = byId.get(blockId(node));
    if (!old) {
      added++;
      continue;
    }
    if (!node.eq(old.node)) modified++;
    if (old.index < last) moved = true;
    last = old.index;
  }
  return {
    added,
    modified,
    deleted: prior.childCount - target.childCount + added,
    moved,
    titleChanged: previous.title !== next.title,
  };
}

// The longest increasing sequence of old indices is the largest set of blocks
// that can stay integrated in Yjs. Re-inserting even an equal node loses anchors.
function stationaryIds(previous: Node, target: Node): Set<string> {
  const old = new Map(previous.children.map((node, index) => [blockId(node), { node, index }]));
  type Link = { id: string; index: number; previous: Link | undefined };
  const tails: Link[] = [];
  for (const node of target.children) {
    const id = blockId(node);
    const match = old.get(id);
    if (!match || match.node.type !== node.type) continue;
    let low = 0,
      high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((tails[mid]?.index ?? Infinity) < match.index) low = mid + 1;
      else high = mid;
    }
    tails[low] = { id, index: match.index, previous: tails[low - 1] };
  }
  const ids = new Set<string>();
  for (let item = tails.at(-1); item; item = item.previous) ids.add(item.id);
  return ids;
}

export function buildRevisionUpdate(
  live: Y.Doc,
  desired: Content,
): { update: Uint8Array; mergedBytes: number; changed: boolean } {
  const scratch = new Y.Doc();
  const material = new Y.Doc();
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(live));
    const before = Y.encodeStateVector(scratch);
    const fragment = scratch.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const schema = getCollabProseMirrorSchema();
    const previous = readBody(scratch);
    const target = parseBody(desired.body);
    const stable = stationaryIds(previous, target);
    const titleChanged = desired.title !== null && desired.title !== yDocReadTitle(scratch);
    const changed = titleChanged || !previous.eq(target);
    const byId = new Map(previous.children.map((node) => [blockId(node), node]));
    const staging = material.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    scratch.transact(() => {
      for (let i = previous.childCount - 1; i >= 0; i--) {
        if (!stable.has(blockId(previous.child(i)))) fragment.delete(i);
      }
      target.children.forEach((node, i) => {
        const id = blockId(node);
        if (!stable.has(id)) {
          staging.delete(0, staging.length);
          prosemirrorJSONToYXmlFragment(schema, { type: "doc", content: [node.toJSON()] }, staging);
          const element = staging.get(0);
          if (!(element instanceof Y.XmlElement)) throw new Error("Invalid revision block.");
          fragment.insert(i, [element.clone()]);
        } else if (!byId.get(id)?.eq(node)) {
          const element = fragment.get(i);
          if (!(element instanceof Y.XmlElement)) throw new Error("Missing revision block.");
          updateYFragment(scratch, element, node, { mapping: new Map(), isOMark: new Map() });
        }
      });
      if (titleChanged && desired.title !== null) yDocSetTitle(scratch, desired.title);
    });
    if (
      !target.eq(readBody(scratch)) ||
      (desired.title !== null && desired.title !== yDocReadTitle(scratch))
    )
      throw new Error("Revision update did not reproduce its target.");
    return {
      update: Y.encodeStateAsUpdate(scratch, before),
      mergedBytes: Y.encodeStateAsUpdate(scratch).byteLength,
      changed,
    };
  } finally {
    scratch.destroy();
    material.destroy();
  }
}
