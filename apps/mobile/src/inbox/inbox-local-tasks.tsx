// What Local Tasks ask, first on Home (PhoneHome board, decision 0208): one card in front and the others as rows.
import type { LocalTaskWait } from "@sigo/bots/contract";
import {
  useOneLocalTask,
  type LocalTaskAnswer,
  type LocalTaskCard as LocalTaskCardModel,
  type LocalTaskCards,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState, Keyboard, Pressable, Text, View } from "react-native";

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
  // As the list has them now: their computer may have gone offline since the press.
  const held = answered.map(
    (item) => waiting.find((other) => keyOf(other) === keyOf(item)) ?? item,
  );

  function without(item: WaitingLocalTask) {
    setAnswered((items) => items.filter((other) => keyOf(other) !== keyOf(item)));
  }

  return (
    <View testID="inbox-local-tasks" className="gap-3 px-4 pt-3">
      {[...held, ...(inFront ? [inFront] : [])].map((item) => (
        <DeckCard
          key={keyOf(item)}
          service={service}
          item={item}
          now={now}
          held={away.has(keyOf(item))}
          canUndo={item === held.at(-1)}
          onHold={() => setAnswered((items) => [...items, item])}
          onReturn={() => {
            without(item);
            setFront(item);
          }}
          onSettled={() => {
            without(item);
            // The list may still name it for a moment.
            setLater((keys) => [...keys.filter((key) => key !== keyOf(item)), keyOf(item)]);
            setFront((shown) => (shown && keyOf(shown) === keyOf(item) ? undefined : shown));
          }}
          onLater={() => {
            setLater((keys) => [...keys.filter((key) => key !== keyOf(item)), keyOf(item)]);
            setFront(rows[0] ?? item);
          }}
          onOpenChat={(outsideId) =>
            onOpenBot({
              environmentId: item.task.environmentId,
              botId: item.task.botId,
              ...(outsideId && { outsideId }),
            })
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
      accessibilityLabel={`${task.bot?.name ?? "You"}, ${ask}, ${task.title}`}
      onPress={onPress}
      className="min-h-[60px] flex-row items-center gap-3 px-4 py-2.5"
    >
      {task.bot && <BotAvatar seed={task.bot.avatar.seed} tone={task.bot.avatar.tone} size="sm" />}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text numberOfLines={1} className="text-callout font-semibold text-fg">
          {task.bot?.name ?? "You"}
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
  readonly onOpenChat: (outsideId?: string) => void;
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
  const { card, done, notSent, dismiss, answer, showNewer } = useOneLocalTask(tasks, taskId);
  const [changes, setChanges] = useState<ReviewChangesRef>();
  /** With the card as it was at the press: another question may stand there when it is sent. */
  const [waitingAnswer, setWaitingAnswer] = useState<{
    readonly card: LocalTaskCardModel;
    readonly answer: LocalTaskAnswer;
  }>();
  const unsent = useRef<() => void>(undefined);

  const sendHeld = useEffectEvent(() => {
    if (!waitingAnswer) return;
    setWaitingAnswer(undefined);
    answer(waitingAnswer.card, waitingAnswer.answer);
  });
  useEffect(() => {
    unsent.current = waitingAnswer && (() => answer(waitingAnswer.card, waitingAnswer.answer));
  });
  // Whoever leaves Home has not taken the answer back.
  useEffect(() => () => unsent.current?.(), []);
  useEffect(() => {
    if (!waitingAnswer) return undefined;
    const timer = setTimeout(() => sendHeld(), canUndo ? UNDO_MS : 0);
    // In the background the system may end the app before the five seconds are over.
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background") sendHeld();
    });
    return () => {
      clearTimeout(timer);
      app.remove();
    };
  }, [waitingAnswer, canUndo]);

  const problem = held && !waitingAnswer && notSent !== undefined;
  // A stale row: it was answered before its card was read.
  const nothing = card === undefined && !tasks.loading && !tasks.failed && !offline;
  const settled = done || (nothing && !held && notSent === undefined);
  const settle = useEffectEvent(onSettled);
  const comeBack = useEffectEvent(onReturn);
  useEffect(() => {
    if (settled) settle();
    else if (problem) comeBack();
  }, [settled, problem]);

  return (
    <>
      {waitingAnswer && (
        <View
          testID="inbox-local-task-undo"
          accessibilityLiveRegion="polite"
          className="flex-row items-center gap-3 rounded-card bg-surface-card px-4 py-2"
        >
          <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
            {`${answerDone(waitingAnswer.answer)} \u00b7 ${title}`}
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
      )}
      {/* The card of a held answer keeps what was typed, for Undo and for an answer that does not arrive. */}
      <View style={{ display: held ? "none" : "flex" }}>
        {card ? (
          <LocalTaskCard
            key={card.key}
            card={card}
            botName={bot?.name ?? "The agent"}
            place={{ kind: "home", bot, computer, onOpenChat, onLater }}
            onAnswer={(value) => {
              Keyboard.dismiss();
              setWaitingAnswer({ card, answer: value });
              onHold();
            }}
            onOpenChanges={setChanges}
            onOpenOutside={bot ? onOpenChat : undefined}
            onShowNewer={showNewer}
          />
        ) : settled ? null : (
          <NoCard
            title={title}
            tasks={tasks}
            offline={offline}
            onClose={notSent === undefined ? undefined : dismiss}
          />
        )}
      </View>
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

/** In the place of a card that cannot be shown. */
function NoCard({
  title,
  tasks,
  offline,
  onClose,
}: {
  readonly title: string;
  readonly tasks: Pick<LocalTaskCards, "loading" | "failed" | "retry">;
  readonly offline: boolean;
  /** Set when an answer was not sent because nothing is left to decide. */
  readonly onClose: (() => void) | undefined;
}) {
  const text = offline
    ? "Computer offline. The card shows when the computer is back."
    : tasks.failed
      ? "Could not read this Task."
      : "Not sent. Nothing is left to decide here.";
  return (
    <View className="gap-3 rounded-card bg-surface-card p-4">
      <Text className="text-callout font-semibold text-fg">{title}</Text>
      {tasks.loading ? (
        <Skeleton className="h-20 w-full rounded-card" />
      ) : (
        <Text accessibilityLiveRegion="polite" className="text-body text-fg-muted">
          {text}
        </Text>
      )}
      {tasks.failed && (
        <Button size="small" variant="secondary" onPress={tasks.retry}>
          Try again
        </Button>
      )}
      {onClose && !tasks.failed && !offline && (
        <Button size="small" variant="secondary" onPress={onClose}>
          Close
        </Button>
      )}
    </View>
  );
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
