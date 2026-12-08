export interface DraftSelection {
  start: number;
  end: number;
}

export function insertClipboardText(
  draft: string,
  selection: DraftSelection | undefined,
  text: string,
): { value: string; selection: DraftSelection } {
  const start = Math.max(0, Math.min(selection?.start ?? draft.length, draft.length));
  const end = Math.max(start, Math.min(selection?.end ?? start, draft.length));
  const cursor = start + text.length;
  return {
    value: draft.slice(0, start) + text + draft.slice(end),
    selection: { start: cursor, end: cursor },
  };
}
