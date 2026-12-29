import type { Editor } from "@tiptap/core";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import type { Transaction } from "@tiptap/pm/state";

import type { LinkableTask } from "./comment-references.ts";
import type { CommentTasks } from "./comment-references.ts";
import { taskMentionAttrs } from "./comment-suggestions.ts";

// `PAY-12` in a comment becomes a link to that Task, when there is one (decision 0215).

const KEY =
  /(?<![\p{Script=Latin}\p{N}_/#-])#?([A-Z][A-Z0-9]*-\d+)(?![\p{Script=Latin}\p{N}_-])/giu;

interface Range {
  readonly from: number;
  readonly to: number;
}

function changedRange({ mapping }: Transaction): Range | undefined {
  let range: Range | undefined;
  mapping.maps.forEach((map, index) => {
    const after = mapping.slice(index + 1);
    map.forEach((_oldStart, _oldEnd, start, end) => {
      const [from, to] = [after.map(start, -1), after.map(end)];
      range = { from: Math.min(range?.from ?? from, from), to: Math.max(range?.to ?? to, to) };
    });
  });
  return range;
}

/** Where the text of a key stands that was a link until `Undo` took it back. */
export type UnlinkedKeys = readonly Range[];

/** Follows the unlinked keys through a change. `Redo` and a deletion end them. */
export function followUnlinkedKeys(before: UnlinkedKeys, transaction: Transaction): UnlinkedKeys {
  const { mapping, docs } = transaction;
  const kept = before.flatMap(({ from, to }) => {
    const [start, end] = [mapping.mapResult(from, 1), mapping.mapResult(to, -1)];
    return start.deletedAfter || end.deletedBefore ? [] : [{ from: start.pos, to: end.pos }];
  });
  if (!isHistoryTransaction(transaction)) return kept;
  mapping.maps.forEach((map, index) => {
    const after = mapping.slice(index + 1);
    map.forEach((oldStart, oldEnd, start, end) => {
      let hadLink = false;
      docs[index]?.nodesBetween(oldStart, oldEnd, ({ type }) => {
        hadLink ||= type.name === "mentionChip";
      });
      if (hadLink && end > start) kept.push({ from: after.map(start, 1), to: after.map(end, -1) });
    });
  });
  return kept;
}

function link(
  editor: Editor,
  tasks: CommentTasks,
  { from, to }: Range,
  { caret, unlinked = [] }: { readonly caret?: number; readonly unlinked?: UnlinkedKeys },
): void {
  const { state, schema, view } = editor;
  const type = schema.nodes["mentionChip"];
  const code = schema.marks["code"];
  const anchor = schema.marks["link"];
  if (!type || !code || !anchor) return;
  const found: (Range & { readonly task: LinkableTask })[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    const text = node.textBetween(0, node.content.size, "\0", "\0");
    for (const match of text.matchAll(KEY)) {
      // The editor makes code of a text only after its second backtick is there.
      if (text.slice(0, match.index).split("`").length % 2 === 0) continue;
      const start = pos + 1 + match.index;
      const end = start + match[0].length;
      // More digits may follow at the caret.
      if (start > to || end < from || end === caret) continue;
      if (unlinked.some((key) => key.from < end && key.to > start)) continue;
      if ([code, anchor].some((mark) => state.doc.rangeHasMark(start, end, mark))) continue;
      const key = match[1]?.toUpperCase();
      const task = tasks.rows.list().find((row) => row.identifier === key);
      if (task) found.push({ from: start, to: end, task });
    }
    return false;
  });
  if (found.length === 0) return;
  const { tr } = state;
  for (const { from: start, to: end, task } of found.toReversed())
    tr.replaceWith(
      start,
      end,
      type.create(taskMentionAttrs(task), null, state.doc.resolve(end).marks()),
    );
  // `Undo` takes back the link and not what was typed.
  view.dispatch(closeHistory(tr));
}

/** Links the keys that were just typed or pasted. One that `Undo` brought back stays as it is. */
export function linkTypedTaskKeys(
  editor: Editor,
  tasks: CommentTasks | undefined,
  transaction: Transaction,
): void {
  if (!tasks || isHistoryTransaction(transaction) || editor.view.composing) return;
  const range = changedRange(transaction);
  if (range) link(editor, tasks, range, { caret: editor.state.selection.head });
}

/** Links every key in the text, which is about to be posted, but not those that `Undo` unlinked. */
export function linkAllTaskKeys(
  editor: Editor,
  tasks: CommentTasks | undefined,
  unlinked: UnlinkedKeys,
): void {
  if (tasks) link(editor, tasks, { from: 0, to: editor.state.doc.content.size }, { unlinked });
}
