// What the Local Tasks of a Bot ask their owner, below the conversation. A settled one is one line.
import type { CoreTerminalRef } from "@sigo/bots/contract";
import {
  newerResult,
  type LivePreviewTarget,
  type LocalTaskCard as LocalTaskCardModel,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Text, View } from "react-native";

import { Button } from "../ui/index.ts";
import { BotAttemptWaits } from "./bot-attempt-waits.tsx";
import { LocalTaskCard, LocalTaskChangesPage } from "./local-task-card.tsx";
import type { BotLocalTasks } from "./use-bot-local-tasks.ts";

export interface LocalTaskCardsHandle {
  /** Scrolls to the first card of a Task. */
  readonly showTask: (taskId: string) => void;
}

export function BotLocalTaskCards({
  ref,
  botName,
  linkedTask,
  tasks: { answer, cards, failed, hasTerminal, retry, target, waits },
  onOpenTerminal,
  onOpenPreview,
  onOpenOutside,
  onShowCard,
}: {
  readonly ref?: Ref<LocalTaskCardsHandle> | undefined;
  readonly botName: string;
  readonly linkedTask?: string | undefined;
  readonly tasks: BotLocalTasks;
  readonly onOpenTerminal: (terminal: CoreTerminalRef, title: string) => void;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly onOpenPreview: (target: LivePreviewTarget) => void;
  /** Scrolls to a card, told by how far its top is from the end of these cards. */
  readonly onShowCard: (fromEnd: number) => void;
}) {
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const [height, setHeight] = useState(0);
  const [tops, setTops] = useState<ReadonlyMap<string, number>>(new Map());

  const linkedTop = linkedTask ? tops.get(linkedTask) : undefined;
  const shown = useRef<string | undefined>(undefined);
  const reveal = useEffectEvent((distance: number) => onShowCard(distance));
  useEffect(() => {
    if (!linkedTask) shown.current = undefined;
    if (!linkedTask || linkedTop === undefined || !height || shown.current === linkedTask) return;
    shown.current = linkedTask;
    reveal(height - linkedTop);
  }, [linkedTask, linkedTop, height]);

  useImperativeHandle(ref, () => ({
    showTask(taskId) {
      const first = cards.find(({ task }) => task.id === taskId);
      const top = first && tops.get(first.key);
      if (top !== undefined) onShowCard(height - top);
    },
  }));

  function placeOf({ task, terminal }: LocalTaskCardModel) {
    return {
      kind: "chat" as const,
      ...(terminal &&
        hasTerminal(terminal) && { onOpenTerminal: () => onOpenTerminal(terminal, task.title) }),
    };
  }

  function openPreviewOf(card: LocalTaskCardModel) {
    const preview = card.kind === "review" ? card.preview : undefined;
    return preview && (() => onOpenPreview(preview));
  }

  /** The newer result of the same Task, when there is one to go to. */
  function newerOf(card: LocalTaskCardModel) {
    const newer = newerResult(cards, card);
    const top = newer && tops.get(newer.key);
    return top === undefined ? undefined : () => onShowCard(height - top);
  }

  return (
    <View
      className="gap-3 pt-3"
      onLayout={({ nativeEvent: { layout } }) => setHeight(layout.height)}
    >
      {failed && (
        <View className="items-start gap-2">
          <Text className="text-body text-fg-muted">
            {`Could not read the Tasks of ${botName}.`}
          </Text>
          <Button size="small" variant="secondary" testID="bot-local-tasks-retry" onPress={retry}>
            Try again
          </Button>
        </View>
      )}
      <BotAttemptWaits waits={waits} hasTerminal={hasTerminal} onOpenTerminal={onOpenTerminal} />
      {cards.map((card) => (
        <View
          key={card.key}
          className={linkedTask === card.key ? "rounded-panel border-2 border-accent" : ""}
          testID={`bot-local-task-${card.key}`}
          onLayout={({ nativeEvent: { layout } }) =>
            setTops((known) =>
              known.get(card.key) === layout.y ? known : new Map([...known, [card.key, layout.y]]),
            )
          }
        >
          <LocalTaskCard
            card={card}
            onOpenOutside={onOpenOutside}
            botName={botName}
            place={placeOf(card)}
            onAnswer={(value) => answer(card, value)}
            onOpenChanges={setChanges}
            onOpenPreview={openPreviewOf(card)}
            onShowNewer={newerOf(card)}
          />
        </View>
      ))}
      {changes && (
        <LocalTaskChangesPage
          target={target}
          changes={changes}
          onClose={() => setChanges(undefined)}
        />
      )}
    </View>
  );
}
