import type { TaskActivityEntry, TaskEvent, TaskEventPayload } from "./events.ts";

const LABEL_ACTIVITY_WINDOW_MS = 5 * 60_000;

type LabelChanges = Extract<TaskEventPayload, { addedLabels: unknown }>;
type LabelSnapshot = LabelChanges["addedLabels"][number];
type LabelChangeEvent = TaskEvent & { payload: LabelChanges };

export type TaskActivityEvent = TaskActivityEntry & {
  readonly mergedReasons?: readonly { readonly id: string; readonly text: string }[];
};

function isLabelChange(event: TaskActivityEntry): event is LabelChangeEvent {
  return event.kind === "labels_changed" && !!event.payload && "addedLabels" in event.payload;
}

function mergeLabelChanges(run: readonly LabelChangeEvent[]): TaskActivityEvent | undefined {
  const first = run[0];
  const last = run.at(-1);
  if (!first || !last || first === last) return first;

  const deltas = new Map<string, { label: LabelSnapshot; added: boolean }>();
  function recordChange(label: LabelSnapshot, added: boolean) {
    if (deltas.get(label.id)?.added === !added) deltas.delete(label.id);
    else deltas.set(label.id, { label, added });
  }
  const mergedReasons: NonNullable<TaskActivityEvent["mergedReasons"]>[number][] = [];
  for (const event of run) {
    for (const label of event.payload.addedLabels) recordChange(label, true);
    for (const label of event.payload.removedLabels) recordChange(label, false);
    if (event.reason) mergedReasons.push({ id: event.id, text: event.reason });
  }
  if (!deltas.size && !mergedReasons.length) return undefined;

  const addedLabels: LabelSnapshot[] = [];
  const removedLabels: LabelSnapshot[] = [];
  for (const { label, added } of deltas.values()) {
    (added ? addedLabels : removedLabels).push(label);
  }
  return {
    ...first,
    createdAt: last.createdAt,
    payload: { addedLabels, removedLabels },
    mergedReasons,
  };
}

/** Groups adjacent label changes from the same account and agent in chronological Activity. */
export function mergeTaskLabelActivity(events: readonly TaskActivityEntry[]): TaskActivityEvent[] {
  const activity: TaskActivityEvent[] = [];
  let run: LabelChangeEvent[] = [];
  function flush() {
    const merged = mergeLabelChanges(run);
    if (merged) activity.push(merged);
    run = [];
  }
  for (const event of events) {
    if (!isLabelChange(event) || event.actorAccountId === null) {
      flush();
      activity.push(event);
      continue;
    }
    const first = run[0];
    if (
      first &&
      (event.taskId !== first.taskId ||
        event.actorAccountId !== first.actorAccountId ||
        event.via !== first.via ||
        event.createdAt - first.createdAt > LABEL_ACTIVITY_WINDOW_MS)
    ) {
      flush();
    }
    run.push(event);
  }
  flush();
  return activity;
}
