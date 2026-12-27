import {
  failureLine,
  requestLine,
  reviewLine,
  type SettledLine,
  type TaskComputerView,
} from "@sigo/bots/contract";
import {
  useOneLocalTask,
  type LocalTaskCard as LocalTaskCardModel,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { useEffect, useRef, useState } from "react";

import { DecisionCardNote, ReviewCardLoading, type NeedsYouPlace } from "../../ui/index.ts";
import { useAccountBots, useBotComputer, useBotLocalTasks } from "./bots-api.ts";
import { CardDialog } from "./card-dialog.tsx";
import { LocalTaskCard, LocalTaskChanges } from "./local-task-card.tsx";
import { TaskDetailsDialog } from "./task-details-dialog.tsx";

/** A quick read shows its card at once instead of flashing bones first. */
const BONES_AFTER_MS = 300;

/**
 * What one Local Task asks its owner, over the page (DeskNeedsYou board). It follows its computer
 * itself, so an answer on another device settles it here too.
 */
export function LocalTaskDialog({
  environmentId,
  botId,
  taskId,
  computerName: knownName,
  closeOnRouteChange,
  onOpenChat,
  onClose,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly taskId: string;
  /** Undefined in a window that does not list the computers. */
  readonly computerName?: string | undefined;
  /** `false` in a tab of the Desktop window, where the route of the page says which tab is in front. */
  readonly closeOnRouteChange?: boolean | undefined;
  readonly onOpenChat: (outside?: string) => void;
  readonly onClose: () => void;
}) {
  const { cloudEnv, avoidWake } = useBotComputer(environmentId);
  const computerName = knownName ?? cloudEnv?.name ?? "This computer";
  const account = useAccountBots(
    [environmentId],
    [{ environmentId, name: computerName, offline: avoidWake }],
  );
  const bot = account.bots.find(({ id }) => id === botId);
  const offline = account.presenceByEnv.get(environmentId)?.offline ?? avoidWake;
  const computer: TaskComputerView = cloudEnv
    ? { kind: "cloud" }
    : { kind: "own", name: computerName };
  const tasks = useBotLocalTasks(environmentId, botId, {
    live: !offline,
    offline,
    computerName,
    isCloud: cloudEnv !== undefined,
  });
  const { card, done, notSent, answer, showNewer } = useOneLocalTask(tasks, taskId);
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const [details, setDetails] = useState(false);
  const focused = useRef<{ readonly key: string; readonly element: HTMLElement }>(undefined);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (done) close.current();
  }, [done]);

  const place: NeedsYouPlace = {
    kind: "needsYou",
    bot: { name: bot?.name ?? "Bot", avatar: bot?.avatar ?? { seed: 1, tone: 1 } },
    computer,
    onOpenChat,
    onOpenDetails: card && (() => setDetails(true)),
    onClose,
  };

  /** What comes into the dialog has the focus, also in the place of a card that was settled. */
  function focusOnce(key: string) {
    return (element: HTMLElement | null) => {
      if (!element || focused.current?.key === key) return;
      focused.current = { key, element };
      element.focus();
    };
  }

  function content() {
    if (!card) {
      if (tasks.loading) return <LateBones onClose={onClose} />;
      return (
        <DecisionCardNote
          ref={focusOnce("nothing")}
          place={place}
          text={
            tasks.failed
              ? `Could not read this Task from ${computerName}.`
              : offline
                ? `Computer offline. This Task is on ${computerName}, and its card shows when the computer is back.`
                : `${notSent === undefined ? "" : "Not sent. "}Nothing is left to decide here.`
          }
          onRetry={tasks.failed ? tasks.retry : undefined}
        />
      );
    }
    const line = settledLine(card, place.bot.name);
    if (line)
      return (
        <DecisionCardNote
          ref={focusOnce(`${card.key}:settled`)}
          place={place}
          title={card.task.title}
          text={`${line.result} \u00b7 ${line.note}`}
        />
      );
    return (
      <LocalTaskCard
        key={card.key}
        ref={focusOnce(card.key)}
        card={card}
        botName={place.bot.name}
        place={place}
        onAnswer={(value) => answer(card, value)}
        onOpenOutside={onOpenChat}
        onOpenChanges={setChanges}
        onShowNewer={showNewer}
      />
    );
  }

  return (
    <>
      <CardDialog
        open
        beside
        closeOnRouteChange={closeOnRouteChange}
        label={`${place.bot.name} needs you`}
        firstFocus={() => focused.current?.element ?? null}
        onClose={onClose}
      >
        {content()}
      </CardDialog>
      <TaskDetailsDialog
        target={tasks.target}
        task={details ? card?.task : undefined}
        botName={place.bot.name}
        computer={computerName}
        offline={offline}
        closeOnRouteChange={closeOnRouteChange}
        onTell={onOpenChat}
        onClose={() => setDetails(false)}
      />
      <CardDialog
        open={changes !== undefined}
        closeOnRouteChange={closeOnRouteChange}
        label={`Changes in r${changes?.revision ?? 1}`}
        onClose={() => setChanges(undefined)}
      >
        {changes && (
          <LocalTaskChanges
            target={tasks.target}
            changes={changes}
            onClose={() => setChanges(undefined)}
          />
        )}
      </CardDialog>
    </>
  );
}

function settledLine(card: LocalTaskCardModel, botName: string): SettledLine | undefined {
  if (card.kind === "review") return reviewLine(card.view);
  if (card.kind === "request") return requestLine(card.view);
  return card.kind === "failure" ? failureLine(card.view, botName) : undefined;
}

function LateBones({ onClose }: { readonly onClose: () => void }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), BONES_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return late && <ReviewCardLoading onClose={onClose} />;
}
