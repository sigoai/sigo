import type { CoreTerminalRef } from "@sigo/bots/contract";
import type { LocalTaskCard as LocalTaskCardModel, ReviewChangesRef } from "@sigo/bots/headless";
import { useRef, useState } from "react";

import { Button } from "../../ui/index.ts";
import { BotAttemptWaits } from "./bot-attempt-waits.tsx";
import type { BotLocalTasks } from "./bots-api.ts";
import { CardDialog } from "./card-dialog.tsx";
import { LocalTaskCard, LocalTaskChanges } from "./local-task-card.tsx";

/** What the Local Tasks of a Bot ask their owner, below the conversation. A settled one is one line. */
export function BotLocalTaskCards({
  botName,
  tasks: { answer, cards, failed, hasTerminal, retry, target, waits },
  onOpenTerminal,
}: {
  readonly botName: string;
  readonly tasks: Pick<
    BotLocalTasks,
    "answer" | "cards" | "failed" | "hasTerminal" | "retry" | "target" | "waits"
  >;
  readonly onOpenTerminal: (terminal: CoreTerminalRef) => void;
}) {
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const shown = useRef(new Map<string, HTMLElement>());

  function placeOf({ terminal }: LocalTaskCardModel) {
    return {
      kind: "chat" as const,
      ...(terminal && hasTerminal(terminal) && { onOpenTerminal: () => onOpenTerminal(terminal) }),
    };
  }

  /** The newer result of the same Task, when there is one to go to. */
  function newerOf(card: LocalTaskCardModel) {
    if (card.kind !== "review" || card.view.review.state !== "superseded") return undefined;
    const { by } = card.view.review;
    const newer = cards.find(
      (other) =>
        other.kind === "review" && other.task.id === card.task.id && other.view.revision === by,
    );
    return newer && (() => shown.current.get(newer.key)?.focus());
  }

  return (
    <>
      {failed && (
        <p role="alert" className="m-0 flex items-center gap-2 text-body text-fg-muted">
          Could not read the Tasks of {botName}.
          <Button type="button" size="small" variant="secondary" onClick={retry}>
            Try again
          </Button>
        </p>
      )}
      <BotAttemptWaits waits={waits} />
      {cards.map((card) => (
        <LocalTaskCard
          key={card.key}
          card={card}
          botName={botName}
          place={placeOf(card)}
          onAnswer={(value) => answer(card, value)}
          onOpenChanges={setChanges}
          onShowNewer={newerOf(card)}
          ref={(element) => {
            if (element) shown.current.set(card.key, element);
            else shown.current.delete(card.key);
          }}
        />
      ))}
      <CardDialog
        open={changes !== undefined}
        label={`Changes in r${changes?.revision ?? 1}`}
        onClose={() => setChanges(undefined)}
      >
        {changes && (
          <LocalTaskChanges
            target={target}
            changes={changes}
            onClose={() => setChanges(undefined)}
          />
        )}
      </CardDialog>
    </>
  );
}
