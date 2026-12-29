import { ChangeSet, simplifyChanges } from "@tiptap/pm/changeset";
import type { Node } from "@tiptap/pm/model";
import { StepMap } from "@tiptap/pm/transform";

interface Change {
  from: number;
  to: number;
  removed: string;
  block: boolean;
}

// ChangeSet compares UTF-16 units. Never put a widget between the two
// halves of a supplementary character when only one half changed.
function splitsCharacter(node: Node, pos: number) {
  if (pos === 0 || pos === node.content.size) return false;
  const code = node.textBetween(pos, pos + 1).charCodeAt(0);
  return code >= 0xdc00 && code <= 0xdfff;
}

function compareText(previous: Node, current: Node, start: number, changes: Change[]) {
  const map = new StepMap([0, previous.content.size, current.content.size]);
  const diff = ChangeSet.create(previous).addSteps(current, [map], null);
  for (const change of simplifyChanges(diff.changes, current)) {
    const left = splitsCharacter(current, change.fromB) ? 1 : 0;
    const right = splitsCharacter(current, change.toB) ? 1 : 0;
    changes.push({
      from: start + change.fromB - left,
      to: start + change.toB + right,
      removed: previous.textBetween(change.fromA - left, change.toA + right, "", "\n"),
      block: false,
    });
  }
}

function blocks(parent: Node, start: number) {
  const result = new Map<string | number, { node: Node; from: number }>();
  parent.forEach((node, offset, index) => {
    const id: unknown = node.attrs["blockId"];
    result.set(typeof id === "string" ? id : index, { node, from: start + offset });
  });
  return result;
}

// Positions always refer to the selected version. Anchor deleted siblings after
// the preceding surviving block, even if that block moved.
function compareBlocks(previous: Node, current: Node, start: number, changes: Change[]) {
  const before = blocks(previous, 0);
  const after = blocks(current, start);
  let anchor = start;
  for (const [id, { node }] of before) {
    const match = after.get(id);
    if (!match || match.node.type !== node.type || (node.isLeaf && !node.eq(match.node))) {
      changes.push({
        from: anchor,
        to: anchor,
        removed: node.textBetween(0, node.content.size, "\n") || node.type.name,
        block: true,
      });
    }
    if (match) anchor = match.from + match.node.nodeSize;
  }
  for (const [id, { node, from }] of after) {
    const old = before.get(id)?.node;
    if (old?.eq(node)) continue;
    if (!old || old.type !== node.type || node.isLeaf) {
      changes.push({ from, to: from + node.nodeSize, removed: "", block: true });
    } else if (node.isTextblock) {
      compareText(old, node, from + 1, changes);
    } else compareBlocks(old, node, from + 1, changes);
  }
}

export function versionDiff(previous: Node, current: Node) {
  const changes: Change[] = [];
  compareBlocks(previous, current, 0, changes);
  return changes;
}
