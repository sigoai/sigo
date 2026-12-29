import type { Editor } from "@tiptap/core";
import type { ReactNode } from "react";

import type { EditorMenuCommand } from "../documents/use-editor-menu.ts";
import {
  type LinkableTask,
  type CommentPerson,
  type CommentReferences,
  type CommentTasks,
} from "./comment-references.ts";

// What `@` and `#` offer in a comment (decision 0215): the members of the Workspace, and its Tasks.

export interface CommentSuggestionCommand extends EditorMenuCommand {
  readonly sign: "@" | "#";
}

export type CommentSuggestion =
  | {
      readonly kind: "member";
      readonly id: string;
      readonly person: CommentPerson;
      /** Another member has the same name. */
      readonly sharesName: boolean;
    }
  | {
      readonly kind: "task";
      readonly id: string;
      readonly task: LinkableTask;
      readonly glyph: ReactNode;
    };

// A sign inside a word is an address or a part of one. Chinese and Japanese have no space before a sign, so
// only Latin letters and digits count.
const PERSON = /(?<![\p{Script=Latin}\p{N}_.])@([^\s@\0][^@\0\n]{0,47})?$/u;
const TASK = /(?<![\p{Script=Latin}\p{N}_/&#])#([^\s#\0][^#\0\n]{0,79})?$/u;
const MAX_TASKS = 8;

/** The `@` or `#` being typed, outside code. */
export function findCommentSuggestionCommand(editor: Editor): CommentSuggestionCommand | null {
  const { selection } = editor.state;
  const { $from } = selection;
  if (!selection.empty || $from.parent.type.spec.code || editor.isActive("code")) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
  const match = [PERSON.exec(before), TASK.exec(before)]
    .filter((found) => found !== null)
    .toSorted((a, b) => b.index - a.index)[0];
  if (!match) return null;
  return {
    sign: match[0].startsWith("@") ? "@" : "#",
    from: $from.start() + match.index,
    to: selection.from,
    query: match[1] ?? "",
  };
}

function wordsOf(query: string): readonly string[] {
  return query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
}

function suggestPeople(references: CommentReferences, query: string): CommentSuggestion[] {
  const words = wordsOf(query);
  return references.people.flatMap((person) => {
    if (references.tasks?.currentId !== undefined && person.id === references.currentAccountId)
      return [];
    const name = person.name.toLocaleLowerCase();
    // Addresses share their ends, so an address fits only from its start.
    const fits =
      words.every((word) => name.includes(word)) ||
      person.email.toLocaleLowerCase().startsWith(words.join(" "));
    if (!fits) return [];
    const sharesName = references.people.some(
      (other) => other.id !== person.id && other.name === person.name,
    );
    return [{ kind: "member" as const, id: person.id, person, sharesName }];
  });
}

/** Tasks that fit, the one with this number first, then the ones that changed last. */
function suggestTasks(tasks: CommentTasks, query: string): CommentSuggestion[] {
  const words = wordsOf(query);
  const found: { readonly task: LinkableTask; readonly isNumber: boolean }[] = [];
  for (const task of tasks.rows.list()) {
    if (task.id === tasks.currentId || task.deletedAt !== null) continue;
    const key = task.identifier?.toLocaleLowerCase() ?? "";
    const text = `${key} ${task.title.toLocaleLowerCase()}`;
    if (!words.every((word) => text.includes(word))) continue;
    found.push({ task, isNumber: words[0] === key || words[0] === String(task.number) });
  }
  return found
    .toSorted(
      (a, b) => Number(b.isNumber) - Number(a.isNumber) || b.task.updatedAt - a.task.updatedAt,
    )
    .slice(0, MAX_TASKS)
    .map(({ task }) => ({
      kind: "task",
      id: task.id,
      task,
      glyph: tasks.statusGlyph(task.statusId),
    }));
}

export function commentSuggestions(
  references: CommentReferences | null,
  { sign, query }: Pick<CommentSuggestionCommand, "sign" | "query">,
): readonly CommentSuggestion[] {
  if (!references) return [];
  if (sign === "@") return suggestPeople(references, query);
  return references.tasks ? suggestTasks(references.tasks, query) : [];
}

/** A Task is written down by its key: a title would be out of date with the next change. */
export function taskMentionAttrs(task: LinkableTask) {
  return { kind: "task", targetId: task.id, label: task.identifier ?? task.title } as const;
}

export function applyCommentSuggestion(
  editor: Editor,
  { from, to }: EditorMenuCommand,
  suggestion: CommentSuggestion,
): void {
  const attrs =
    suggestion.kind === "task"
      ? taskMentionAttrs(suggestion.task)
      : { kind: "member", targetId: suggestion.id, label: suggestion.person.name };
  editor
    .chain()
    .focus()
    .deleteRange({ from, to })
    .insertContent([
      { type: "mentionChip", attrs },
      { type: "text", text: " " },
    ])
    .run();
}
