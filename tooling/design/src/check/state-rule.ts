// One rule about what a person sees on a board, and how to read an expanded board.
import { childrenOf, isElement, isText, type ChildNode, type Element } from "../board-source.ts";

export type StateRule = {
  name: string;
  /** A state whose HTML does not match cannot break the rule, so it is not parsed. */
  relevant: RegExp;
  problems: (elements: Element[]) => string[];
};

export function textOf(node: ChildNode): string {
  if (isText(node)) return node.value;
  return childrenOf(node).map(textOf).join("");
}

export function descendants(element: Element, found: Element[] = []): Element[] {
  for (const child of childrenOf(element)) {
    if (!isElement(child)) continue;
    found.push(child);
    descendants(child, found);
  }
  return found;
}
