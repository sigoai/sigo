import type { SelectedDescriptionEntry } from "@sigo/collab/schema";
import { useEffect, useEffectEvent, useState } from "react";

import {
  descriptionConversionScope,
  listDescriptionConversionIntents,
  readDescriptionConversionIntent,
  removeDescriptionConversionIntent,
  saveDescriptionConversionIntent,
  subscribeDescriptionConversions,
  type TaskDescriptionConversionIntent,
} from "./task-description-conversion-storage.ts";
import {
  advanceDescriptionConversion,
  planDescriptionConversion,
  type DescriptionConversionOptions,
} from "./task-description-conversion-workflow.ts";

export interface TaskDescriptionConversions {
  readonly intents: readonly TaskDescriptionConversionIntent[];
  start(taskId: string, selection: readonly SelectedDescriptionEntry[]): void;
  undo(id: string): void;
  dismiss(id: string): void;
}

export function descriptionConversionSuccess(count: number): string {
  return `${count} sub-task${count === 1 ? "" : "s"} created from the description`;
}

export function useTaskDescriptionConversions(
  options: DescriptionConversionOptions | null,
  isOffline: boolean,
  onConverted: (id: string, label: string, undo: () => void) => void,
): TaskDescriptionConversions | undefined {
  const scope = options
    ? descriptionConversionScope(options.serviceOrigin, options.workspaceId, options.accountId)
    : null;
  const session = options?.session;
  const [list, setList] = useState<{
    readonly scope: string;
    readonly intents: readonly TaskDescriptionConversionIntent[];
  }>();

  function undo(id: string) {
    if (!scope) return;
    const intent = readDescriptionConversionIntent(scope, id);
    if (intent?.canUndo && (intent.phase === "replaced" || intent.phase === "source_conflict")) {
      saveDescriptionConversionIntent(scope, { ...intent, phase: "undo" });
    }
  }

  const advance = useEffectEvent((intent: TaskDescriptionConversionIntent, signal: AbortSignal) =>
    options &&
    (intent.recoveryGeneration ?? 1) === (options.session.getRecoveryGeneration?.() ?? 1) &&
    (!isOffline || intent.phase === "create")
      ? advanceDescriptionConversion(options, intent, signal)
      : Promise.resolve(intent),
  );
  const notify = useEffectEvent((intent: TaskDescriptionConversionIntent) => {
    onConverted(intent.id, descriptionConversionSuccess(intent.taskIds?.length ?? 0), () =>
      undo(intent.id),
    );
  });

  useEffect(() => {
    if (!scope || !session) return;
    const controller = new AbortController();
    const inFlight = new Set<string>();
    function refresh() {
      if (controller.signal.aborted || !scope) return;
      const intents = listDescriptionConversionIntents(scope);
      setList({ scope, intents });
      for (const intent of intents) {
        if (
          inFlight.has(intent.id) ||
          (intent.phase !== "create" && intent.phase !== "replace" && intent.phase !== "undo")
        )
          continue;
        inFlight.add(intent.id);
        void advance(intent, controller.signal)
          .then((next) => {
            if (controller.signal.aborted || next === intent) return;
            const current = readDescriptionConversionIntent(scope, intent.id);
            if (current?.phase !== intent.phase) return;
            if (!next) {
              removeDescriptionConversionIntent(scope, intent.id);
              return;
            }
            saveDescriptionConversionIntent(scope, next);
            if (next.phase === "replaced" && next.canUndo) notify(next);
            if (next.phase === "replace") queueMicrotask(refresh);
          })
          .catch(() => {
            // Connectivity and temporarily unavailable rooms leave their persisted phase retryable.
          })
          .finally(() => inFlight.delete(intent.id));
      }
    }
    const unsubscribe = subscribeDescriptionConversions(scope, refresh);
    const timer = setInterval(refresh, 2_000);
    queueMicrotask(refresh);
    return () => {
      controller.abort();
      unsubscribe();
      clearInterval(timer);
    };
  }, [scope, session]);

  if (!scope) return undefined;
  return {
    intents: list?.scope === scope ? list.intents : [],
    start(taskId, selection) {
      const intent = planDescriptionConversion(taskId, selection);
      if (intent)
        saveDescriptionConversionIntent(scope, {
          ...intent,
          recoveryGeneration: session?.getRecoveryGeneration?.() ?? 1,
        });
    },
    undo,
    dismiss(id) {
      removeDescriptionConversionIntent(scope, id);
    },
  };
}
