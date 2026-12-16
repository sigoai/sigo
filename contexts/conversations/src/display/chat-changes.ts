import type { ChatChangedFile, ChatEntry } from "./chat-view-types.ts";

/** The changes card's entry: the files a finished turn edited, summed (decisions 0117, 0150). */
export function changesCard(id: string, files: readonly ChatChangedFile[]): ChatEntry {
  const sum = (count: "added" | "removed") => files.reduce((total, file) => total + file[count], 0);
  return { kind: "changes", id, files, added: sum("added"), removed: sum("removed") };
}

/**
 * The message Undo sends the agent (decision 0150): it asks the agent to restore the files, as the Claude app does, so
 * it works with every agent; it is not a checkpoint restore.
 */
export function undoMessage(files: readonly ChatChangedFile[]): string {
  const list = files.map((file) => `- ${file.path}`).join("\n");
  const these = files.length === 1 ? "this file" : `these ${files.length} files`;
  return `Undo the changes you made to ${these} in your last turn and restore them to their previous state:\n${list}`;
}
