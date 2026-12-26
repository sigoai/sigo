// What Local Tasks ask, first on Home (PhoneHome board, decision 0208): one card in front and the others as rows.
import type { LocalTaskWait } from "@sigo/bots/contract";
import {
  useOneLocalTask,
  type LocalTaskAnswer,
  type LocalTaskCard as LocalTaskCardModel,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { SelectedBotRef } from "../bots/bots-list-screen.tsx";
import { LocalTaskCard, LocalTaskChangesPage } from "../bots/local-task-card.tsx";
import type { WaitingLocalTask } from "../bots/use-account-bots.ts";
import { useBotLocalTasks } from "../bots/use-bot-local-tasks.ts";
import { BotAvatar, Button, ListSectionHeader, Skeleton, StatusDot } from "../ui/index.ts";

/** How long an answer given on Home can be taken back (rule A12). */
const UNDO_MS = 5_000;

const ASKS: Readonly<Record<LocalTaskWait, string>> = {
  review: "Review",
  failure: "Failed",
  kept_worktree: "Changes left",
  question: "Question",
  guardrail: "Guardrail",
};

/** The next result of the same Task is another question. */
function keyOf({ task }: WaitingLocalTask): string {
  return [task.environmentId, task.taskId, task.waitsFor, task.since].join(":");
}

/** The longest wait first. What cannot be answered now goes behind, and `Later` last. */
function deckOrder(waiting: readonly WaitingLocalTask[], later: readonly string[]) {
  const rank = (item: WaitingLocalTask) => {
    const put = later.indexOf(keyOf(item));
    return put >= 0 ? 2 + put : item.offline ? 1 : 0;
  };
  return waiting.toSorted((a, b) => rank(a) - rank(b));
}

export function InboxLocalTasks({
  service,
  waiting,
  now,
  onOpenBot,
}: {
  readonly service: URL;
  readonly waiting: readonly WaitingLocalTask[];
  readonly now: number;
  readonly onOpenBot: (ref: SelectedBotRef) => void;
}) {
  const [later, setLater] = useState<readonly string[]>([]);
  /** The card in front. It stays when something older comes in, and when another device answers it. */
  const [front, setFront] = useState<WaitingLocalTask>();
  /** Answered here and not settled yet; the last one can still be taken back. */
  const [answered, setAnswered] = useState<readonly WaitingLocalTask[]>([]);

  const away = new Set(answered.map(keyOf));
  const deck = deckOrder(waiting, later).filter((item) => !away.has(keyOf(item)));
  const inFront =
    front && !away.has(keyOf(front))
      ? (deck.find((item) => keyOf(item) === keyOf(front)) ?? front)
      : deck[0];
  if (inFront && (!front || keyOf(inFront) !== keyOf(front))) setFront(inFront);
  if (!inFront && answered.length === 0) return null;
  const rows = deck.filter((item) => !inFront || keyOf(item) !== keyOf(inFront));
  const last = answered.at(-1);

  function without(item: WaitingLocalTask) {
    setAnswered((items) => items.filter((other) => keyOf(other) !== keyOf(item)));
  }

  return (
    <View testID="inbox-local-tasks" className="gap-3 px-4 pt-3">
      {[...answered, ...(inFront ? [inFront] : [])].map((item) => (
        <DeckCard
          key={keyOf(item)}
          service={service}
          item={item}
          now={now}
          held={away.has(keyOf(item))}
          canUndo={item === last}
          onHold={() => setAnswered((items) => [...items, item])}
          onReturn={() => {
            without(item);
            setFront(item);
          }}
          onSettled={() => {
            without(item);
            setFront((shown) => (shown && keyOf(shown) === keyOf(item) ? undefined : shown));
          }}
          onLater={() => {
            setLater((keys) => [...keys.filter((key) => key !== keyOf(item)), keyOf(item)]);
            setFront(rows[0] ?? item);
          }}
          onOpenChat={() =>
            onOpenBot({ environmentId: item.task.environmentId, botId: item.task.botId })
          }
        />
      ))}
      {rows.length > 0 && (
        <View>
          <ListSectionHeader label="Next" count={rows.length} />
          <View className="overflow-hidden rounded-card bg-surface-card">
            {rows.map((item) => (
              <DeckRow key={keyOf(item)} item={item} onPress={() => setFront(item)} />
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

function DeckRow({
  item: { task, offline },
  onPress,
}: {
  readonly item: WaitingLocalTask;
  readonly onPress: () => void;
}) {
  const ask = offline ? "Computer offline" : ASKS[task.waitsFor];
  return (
    <Pressable
      testID={`inbox-local-task-${task.taskId}`}
      accessibilityRole="button"
      accessibilityLabel={`${task.bot.name}, ${ask}, ${task.title}`}
      onPress={onPress}
      className="min-h-[60px] flex-row items-center gap-3 px-4 py-2.5"
    >
      <BotAvatar seed={task.bot.avatar.seed} tone={task.bot.avatar.tone} size="sm" />
      <View className="min-w-0 flex-1 gap-0.5">
        <Text numberOfLines={1} className="text-callout font-semibold text-fg">
          {task.bot.name}
        </Text>
        <Text numberOfLines={1} className="text-body text-fg-muted">
          {`${ask} \u00b7 ${task.title}`}
        </Text>
      </View>
      <StatusDot status="attention" size="sm" />
    </Pressable>
  );
}

/** The card of one Task. While its answer can be taken back, it is a notice with `Undo`. */
function DeckCard({
  service,
  item: { task, computer, offline },
  now,
  held,
  canUndo,
  onHold,
  onReturn,
  onSettled,
  onLater,
  onOpenChat,
}: {
  readonly service: URL;
  readonly item: WaitingLocalTask;
  readonly now: number;
  readonly held: boolean;
  /** Only the last answer can be taken back; the next one sends it. */
  readonly canUndo: boolean;
  readonly onHold: () => void;
  readonly onReturn: () => void;
  readonly onSettled: () => void;
  readonly onLater: () => void;
  readonly onOpenChat: () => void;
}) {
  const { environmentId, botId, taskId, bot, title } = task;
  const tasks = useBotLocalTasks({
    service,
    environmentId,
    botId,
    live: !offline,
    offline,
    computer,
    now,
  });
  const { card, done, answer, showNewer } = useOneLocalTask(tasks, taskId);
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const [waitingAnswer, setWaitingAnswer] = useState<LocalTaskAnswer>();
  const unsent = useRef<() => void>(undefined);

  function send(value: LocalTaskAnswer) {
    setWaitingAnswer(undefined);
    answer(value);
  }
  const sendHeld = useEffectEvent(() => {
    if (waitingAnswer) send(waitingAnswer);
  });
  useEffect(() => {
    unsent.current = waitingAnswer && (() => answer(waitingAnswer));
  });
  // Whoever leaves Home has not taken the answer back.
  useEffect(() => () => unsent.current?.(), []);
  useEffect(() => {
    if (!waitingAnswer) return undefined;
    const timer = setTimeout(() => sendHeld(), canUndo ? UNDO_MS : 0);
    return () => clearTimeout(timer);
  }, [waitingAnswer, canUndo]);

  const problem = held && !waitingAnswer && card !== undefined && wasNotSent(card);
  // A stale row: it was answered before its card was read.
  const nothing = card === undefined && !tasks.loading && !tasks.failed && !offline;
  const settled = done || nothing;
  const settle = useEffectEvent(onSettled);
  const comeBack = useEffectEvent(onReturn);
  useEffect(() => {
    if (settled) settle();
    else if (problem) comeBack();
  }, [settled, problem]);

  if (held)
    return (
      waitingAnswer && (
        <View
          testID="inbox-local-task-undo"
          accessibilityLiveRegion="polite"
          className="flex-row items-center gap-3 rounded-card bg-surface-card px-4 py-2"
        >
          <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
            {`${answerDone(waitingAnswer)} \u00b7 ${title}`}
          </Text>
          <Button
            size="small"
            variant="ghost"
            onPress={() => {
              setWaitingAnswer(undefined);
              onReturn();
            }}
          >
            Undo
          </Button>
        </View>
      )
    );
  if (!card)
    return (
      <View className="gap-3 rounded-card bg-surface-card p-4">
        <Text className="text-callout font-semibold text-fg">{title}</Text>
        {tasks.loading ? (
          <Skeleton className="h-20 w-full rounded-card" />
        ) : (
          <Text className="text-body text-fg-muted">
            {offline
              ? "Computer offline. The card shows when the computer is back."
              : "Could not read this Task."}
          </Text>
        )}
        {tasks.failed && (
          <Button size="small" variant="secondary" onPress={tasks.retry}>
            Try again
          </Button>
        )}
      </View>
    );
  return (
    <>
      <LocalTaskCard
        key={card.key}
        card={card}
        botName={bot.name}
        place={{ kind: "home", bot, computer, onOpenChat, onLater }}
        onAnswer={(value) => {
          setWaitingAnswer(value);
          onHold();
        }}
        onOpenChanges={setChanges}
        onShowNewer={showNewer}
      />
      {changes && (
        <LocalTaskChangesPage
          target={tasks.target}
          changes={changes}
          onClose={() => setChanges(undefined)}
        />
      )}
    </>
  );
}

function wasNotSent(card: LocalTaskCardModel): boolean {
  if (card.kind === "answers") return false;
  const state = card.kind === "review" ? card.view.review : card.view.state;
  return state.state === "open" && state.delivery.state === "not_sent";
}

function answerDone(answer: LocalTaskAnswer): string {
  switch (answer.kind) {
    case "accept":
      return "Accepted";
    case "request_changes":
      return "Changes requested";
    case "restart":
      return "Starting again";
    case "tell":
      return "Told";
    case "cancel_task":
      return "Task canceled";
    case "follow_up":
      return "Follow-up Task";
    case "discard":
      return "Changes discarded";
    case "approve":
      return "Approved";
    case "decline":
      return "Declined";
    case "answer":
    case "correct":
    case "retry":
    case "use_another_model":
    case "dismiss":
      return "Answered";
  }
}
