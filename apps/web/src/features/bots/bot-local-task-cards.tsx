import type { LocalTaskRow } from "@sigo/bots/contract";
import {
  isTaskAsk,
  newerResult,
  type LivePreviewTarget,
  type LocalTaskCard as LocalTaskCardModel,
  type ReviewChangesRef,
} from "@sigo/bots/headless";
import { useRef, useState } from "react";

import { LocalTaskRows, Button } from "../../ui/index.ts";
import type { BotLocalTasks } from "./bots-api.ts";
import { LocalTaskCard, LocalTaskChangesDialog } from "./local-task-card.tsx";

/**
 * The Local Tasks of a Bot in its conversation (decision 0225): what was settled, one row for each Task that goes on, and
 * last the results to look at. What asks something stands in the card at the bottom instead.
 */
export function BotLocalTaskCards({
  botName,
  linked,
  rows,
  tasks: { answer, cards, failed, retry, target },
  onOpenTask,
  onRequestChanges,
  onOpenPreview,
  onOpenOutside,
}: {
  readonly botName: string;
  /** The result that a link led to. */
  readonly linked?: string | undefined;
  readonly rows: readonly LocalTaskRow[];
  readonly tasks: Pick<BotLocalTasks, "answer" | "cards" | "failed" | "retry" | "target">;
  readonly onOpenTask: (taskId: string) => void;
  /** The next words in the message field say what should change. */
  readonly onRequestChanges: (card: LocalTaskCardModel) => void;
  readonly onOpenPreview: (target: LivePreviewTarget) => void;
  readonly onOpenOutside: (id: string) => void;
}) {
  const [changes, setChanges] = useState<ReviewChangesRef>();
  const shown = useRef(new Map<string, HTMLElement>());

  /** The newer result of the same Task, when there is one to go to. */
  function newerOf(card: LocalTaskCardModel) {
    const newer = newerResult(cards, card);
    return newer && (() => shown.current.get(newer.key)?.focus());
  }

  function show(card: LocalTaskCardModel) {
    const preview = card.kind === "review" ? card.preview : undefined;
    return (
      // The page of the Task leads here.
      <div
        key={card.key}
        data-task-id={card.task.id}
        data-linked-decision={linked === card.key ? "" : undefined}
        className={linked === card.key ? "max-w-170 rounded-panel ring-2 ring-accent" : undefined}
      >
        <LocalTaskCard
          card={card}
          onOpenOutside={onOpenOutside}
          botName={botName}
          place={{ kind: "chat" }}
          onAnswer={(value) => answer(card, value)}
          onOpenChanges={setChanges}
          onOpenPreview={preview && (() => onOpenPreview(preview))}
          onRequestChanges={() => onRequestChanges(card)}
          onShowNewer={newerOf(card)}
          ref={(element) => {
            if (element) shown.current.set(card.key, element);
            else shown.current.delete(card.key);
          }}
        />
      </div>
    );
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
      {/* What the Bot answered for its owner is on the page of the Task. */}
      {cards.filter(({ kind, open }) => !open && kind !== "answers").map(show)}
      {rows.length > 0 && <LocalTaskRows tasks={rows} onOpen={onOpenTask} />}
      {cards.filter((card) => card.open && !isTaskAsk(card)).map(show)}
      <LocalTaskChangesDialog
        target={target}
        changes={changes}
        onClose={() => setChanges(undefined)}
      />
    </>
  );
}
