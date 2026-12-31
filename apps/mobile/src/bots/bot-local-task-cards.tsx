// The Local Tasks of a Bot in its conversation (decision 0225): what was settled, one row for each Task that goes on, and
// last the results to look at. What asks something stands in the card at the bottom instead.
import type { LocalTaskRow } from "@sigo/bots/contract";
import {
  isTaskAsk,
  newerResult,
  type LivePreviewTarget,
  type LocalTaskCard as LocalTaskCardModel,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Text, View } from "react-native";

import { LocalTaskRows, Button } from "../ui/index.ts";
import { LocalTaskCard, LocalTaskChangesPage } from "./local-task-card.tsx";
import type { BotLocalTasks } from "./use-bot-local-tasks.ts";

export interface LocalTaskCardsHandle {
  /** Scrolls to the result of a Task that waits to be looked at. */
  readonly showTask: (taskId: string) => void;
}

export function BotLocalTaskCards({
  ref,
  botName,
  linked,
  show: shownTask,
  rows,
  tasks: { answer, cards, failed, retry, target },
  onOpenTask,
  onOpenPreview,
  onOpenOutside,
  onRequestChanges,
  onShowCard,
}: {
  readonly ref?: Ref<LocalTaskCardsHandle> | undefined;
  readonly botName: string;
  /** The result that a link led to. */
  readonly linked?: string | undefined;
  /** The Task whose result is scrolled to once it is drawn. */
  readonly show?: { readonly id: string } | undefined;
  readonly rows: readonly LocalTaskRow[];
  readonly tasks: Pick<BotLocalTasks, "answer" | "cards" | "failed" | "retry" | "target">;
  readonly onOpenTask: (taskId: string) => void;
  readonly onOpenPreview: (target: LivePreviewTarget) => void;
  readonly onOpenOutside: (id: string) => void;
  /** The next words in the message field say what should change. */
  readonly onRequestChanges: (card: LocalTaskCardModel) => void;
  /** Scrolls to a card, told by how far its top is from the end of these cards. */
  readonly onShowCard: (fromEnd: number) => void;
}) {
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const [height, setHeight] = useState(0);
  const [tops, setTops] = useState<ReadonlyMap<string, number>>(new Map());
  const results = cards.filter((card) => card.open && !isTaskAsk(card));

  const linkedTop = linked === undefined ? undefined : tops.get(linked);
  const revealed = useRef<string | undefined>(undefined);
  const reveal = useEffectEvent((fromEnd: number) => onShowCard(fromEnd));
  useEffect(() => {
    if (linked === undefined) revealed.current = undefined;
    if (!linked || linkedTop === undefined || !height || revealed.current === linked) return;
    revealed.current = linked;
    reveal(height - linkedTop);
  }, [linked, linkedTop, height]);

  const shownKey = shownTask && results.find(({ task }) => task.id === shownTask.id)?.key;
  const shownTop = shownKey === undefined ? undefined : tops.get(shownKey);
  const shownFor = useRef<object>(undefined);
  useEffect(() => {
    if (!shownTask || shownTop === undefined || !height || shownFor.current === shownTask) return;
    shownFor.current = shownTask;
    reveal(height - shownTop);
  }, [shownTask, shownTop, height]);

  useImperativeHandle(ref, () => ({
    showTask(taskId) {
      const first = results.find(({ task }) => task.id === taskId);
      const top = first && tops.get(first.key);
      if (top !== undefined) onShowCard(height - top);
    },
  }));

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

  const show = (card: LocalTaskCardModel) => (
    <View
      key={card.key}
      className={linked === card.key ? "rounded-panel border-2 border-accent" : ""}
      testID={`bot-local-task-${card.key}`}
      onLayout={({ nativeEvent: { layout } }) =>
        setTops((known) =>
          known.get(card.key) === layout.y ? known : new Map([...known, [card.key, layout.y]]),
        )
      }
    >
      <LocalTaskCard
        card={card}
        botName={botName}
        place={{ kind: "chat" }}
        onAnswer={(value) => answer(card, value)}
        onOpenOutside={onOpenOutside}
        onOpenChanges={setChanges}
        onOpenPreview={openPreviewOf(card)}
        onRequestChanges={() => onRequestChanges(card)}
        onShowNewer={newerOf(card)}
      />
    </View>
  );

  return (
    <View
      className="gap-[20px] pt-[20px]"
      onLayout={({ nativeEvent: { layout } }) => setHeight(layout.height)}
    >
      {failed && (
        <View className="items-start gap-2 px-[16px]">
          <Text className="text-body text-fg-muted">
            {`Could not read the Tasks of ${botName}.`}
          </Text>
          <Button size="small" variant="secondary" testID="bot-local-tasks-retry" onPress={retry}>
            Try again
          </Button>
        </View>
      )}
      {/* What the Bot answered for its owner is on the page of the Task. */}
      {cards.filter(({ kind, open }) => !open && kind !== "answers").map(show)}
      {rows.length > 0 && <LocalTaskRows tasks={rows} onOpen={onOpenTask} />}
      {results.map(show)}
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
