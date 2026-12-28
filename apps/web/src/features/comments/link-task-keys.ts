import type { TaskRow } from "@sigo/tasks/contract";
import type { Editor } from "@tiptap/core";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import type { Transaction } from "@tiptap/pm/state";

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

function link(editor: Editor, tasks: CommentTasks, { from, to }: Range, caret?: number): void {
  const { state, schema, view } = editor;
  const type = schema.nodes["mentionChip"];
  const code = schema.marks["code"];
  const anchor = schema.marks["link"];
  if (!type || !code || !anchor) return;
  const found: (Range & { readonly task: TaskRow })[] = [];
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
  if (range) link(editor, tasks, range, editor.state.selection.head);
}

/** Links every key in the text, which is about to be posted. */
export function linkAllTaskKeys(editor: Editor, tasks: CommentTasks | undefined): void {
  if (tasks) link(editor, tasks, { from: 0, to: editor.state.doc.content.size });
}
