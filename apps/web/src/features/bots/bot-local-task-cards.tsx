import type { CoreTerminalRef } from "@sigo/bots/contract";
import {
  newerResult,
  type LivePreviewTarget,
  type LocalTaskCard as LocalTaskCardModel,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { useRef, useState } from "react";

import { Button } from "../../ui/index.ts";
import { BotAttemptWaits } from "./bot-attempt-waits.tsx";
import type { BotLocalTasks } from "./bots-api.ts";
import { LocalTaskCard, LocalTaskChangesDialog } from "./local-task-card.tsx";

/** What the Local Tasks of a Bot ask their owner, below the conversation. A settled one is one line. */
export function BotLocalTaskCards({
  botName,
  linkedTask,
  tasks: { answer, cards, failed, hasTerminal, retry, target, waits },
  onOpenTerminal,
  onOpenPreview,
  onOpenOutside,
}: {
  readonly botName: string;
  readonly linkedTask?: string | undefined;
  readonly tasks: Pick<
    BotLocalTasks,
    "answer" | "cards" | "failed" | "hasTerminal" | "retry" | "target" | "waits"
  >;
  readonly onOpenTerminal: (terminal: CoreTerminalRef) => void;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly onOpenPreview: (target: LivePreviewTarget) => void;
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
    const newer = newerResult(cards, card);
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
      <BotAttemptWaits waits={waits} hasTerminal={hasTerminal} onOpenTerminal={onOpenTerminal} />
      {cards.map((card) => {
        const preview = card.kind === "review" ? card.preview : undefined;
        return (
          // Bot home leads here by the Task.
          <div
            key={card.key}
            data-task-id={card.task.id}
            data-linked-decision={linkedTask === card.key ? "" : undefined}
            className={linkedTask === card.key ? "rounded-panel ring-2 ring-accent" : undefined}
          >
            <LocalTaskCard
              card={card}
              onOpenOutside={onOpenOutside}
              botName={botName}
              place={placeOf(card)}
              onAnswer={(value) => answer(card, value)}
              onOpenChanges={setChanges}
              onOpenPreview={preview && (() => onOpenPreview(preview))}
              onShowNewer={newerOf(card)}
              ref={(element) => {
                if (element) shown.current.set(card.key, element);
                else shown.current.delete(card.key);
              }}
            />
          </div>
        );
      })}
      <LocalTaskChangesDialog
        target={target}
        changes={changes}
        onClose={() => setChanges(undefined)}
      />
    </>
  );
}
