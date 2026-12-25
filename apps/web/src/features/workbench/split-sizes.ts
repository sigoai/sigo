import type { LayoutNode } from "@sigo/layout/contract";
import type { SplitSizes } from "@sigo/terminal-engine/bindings";

/** The tree of a tab with sizes that its layout does not have yet. */
export function withSizes(node: LayoutNode, resized: SplitSizes): LayoutNode {
  if (!node.children) return node;
  const weights =
    node.id === resized.splitId
      ? new Map(resized.sizes.map(({ id, weight }) => [id, weight]))
      : undefined;
  return {
    ...node,
    children: node.children.map((child) => {
      const weight = weights?.get(child.id);
      return withSizes(
        weight === undefined ? child : { ...child, size: { ...child.size, weight } },
        resized,
      );
    }),
  };
}
