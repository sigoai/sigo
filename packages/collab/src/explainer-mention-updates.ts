import * as Y from "yjs";
import { z } from "zod";

import { normalizeCollabMentionKind } from "./mention-extension.ts";

const explainerIdSchema = z.uuid();

function isExplainerKind(item: Y.Item): boolean {
  return (
    item.parentSub === "kind" &&
    item.content.getContent().some((value) => normalizeCollabMentionKind(value) === "explainer")
  );
}

function isIdentityAttribute(item: Y.Item): boolean {
  if (item.content instanceof Y.ContentDeleted) return true;
  const values = item.content.getContent();
  switch (item.parentSub) {
    case "kind":
      return values.every((value) => value === "explainer");
    case "targetId":
      return values.every((value) => value === "" || explainerIdSchema.safeParse(value).success);
    case "label":
      return values.every((value) => value === "");
    default:
      return false;
  }
}

/** Checks integrated items before garbage collection so overwritten or deleted metadata cannot enter the log. */
export function hasUnsafeExplainerMentionHistory(doc: Y.Doc): boolean {
  const mentionItems = new Map<Y.XmlElement, Y.Item[]>();
  for (const structs of doc.store.clients.values()) {
    for (const item of structs) {
      if (!(item instanceof Y.Item)) continue;
      const parent = item.parent;
      if (!(parent instanceof Y.XmlElement) || parent.nodeName !== "mentionChip") continue;
      const items = mentionItems.get(parent);
      if (items) items.push(item);
      else mentionItems.set(parent, [item]);
    }
  }
  for (const items of mentionItems.values()) {
    if (items.some(isExplainerKind) && items.some((item) => !isIdentityAttribute(item)))
      return true;
  }
  return false;
}
