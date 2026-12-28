import type { LendTaskView, LentTerminal, OpenProposalView } from "@sigo/bots/contract";
import type { SaveTaskWords } from "@sigo/bots/headless";
import { useState } from "react";

import { AgentMark } from "./agent-mark.tsx";
import { TaskFields } from "./bot-lend-card-fields.tsx";
import {
  Action,
  Effect,
  FOCUS,
  Footer,
  Offline,
  Quiet,
  SMALL,
  Surface,
  TaskWords,
} from "./bot-lend-card-parts.tsx";
import {
  CardActions,
  CardButton,
  CardEffect,
  CardFooter,
  CardText,
  CardTitle,
  DecisionCardSurface,
} from "./decision-card-parts.tsx";
import { cn } from "./lib/utils.ts";

// What a Bot shows in its conversation about terminals that it looks after (board BotLendCard,
// design decision 0209).

interface LendProposalCardProps {
  readonly view: OpenProposalView;
  readonly onLend: (terminal: LentTerminal) => void;
  readonly onDismiss: () => void;
  readonly onNewTerminal: () => void;
}

/**
 * Terminals that a Bot offers to look after, in the card at the bottom of the conversation. Nothing is lent until the
 * person presses a row. The rows have no number key: lending gives an agent to the Bot.
 */
function LendProposalCard({ view, onLend, onDismiss, onNewTerminal }: LendProposalCardProps) {
  return (
    <DecisionCardSurface place="bottom" data-slot="bot-lend-card" aria-label={view.title}>
      <CardTitle>{view.title}</CardTitle>
      <CardText>{view.about}</CardText>
      {view.kind === "none" ? (
        <CardFooter>
          <CardActions>
            <CardButton tone="second" onClick={onDismiss}>
              Not now
            </CardButton>
            <CardButton tone="main" onClick={onNewTerminal}>
              {"New terminal\u2026"}
            </CardButton>
          </CardActions>
        </CardFooter>
      ) : (
        <>
          <ul className="-mx-2 mt-2 mb-0 flex list-none flex-col p-0">
            {view.rows.map((row) => (
              <li key={row.key}>
                <button
                  type="button"
                  disabled={row.off}
                  onClick={() => onLend(row.terminal)}
                  className={cn(
                    "box-border flex min-h-9 w-full cursor-pointer items-start gap-2.5 rounded-row border-0 bg-transparent p-2 text-left text-body-lg leading-5 text-fg hover:bg-fill-hover disabled:cursor-default disabled:bg-transparent disabled:text-fg-disabled",
                    FOCUS,
                  )}
                >
                  <span className="sr-only">Lend</span>
                  <AgentMark agent={row.agent} fallback="agent" aria-hidden="true" />
                  <span className="flex min-w-0 flex-1 flex-col text-pretty">
                    <span className="wrap-anywhere">
                      <span className="font-medium">{row.title}</span>{" "}
                      <span className="text-body whitespace-nowrap text-fg-muted">{row.place}</span>
                    </span>
                    {row.note && <span className="text-body text-fg-muted">{row.note}</span>}
                    {row.problem && (
                      <span role="status" className="text-body text-danger">
                        {row.problem}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {view.others && <CardEffect>{view.others}</CardEffect>}
          {view.offline && <Offline text={view.offline} />}
          <div className="flex pt-1">
            <Quiet disabled={view.offline !== undefined} onClick={onDismiss}>
              None of these
            </Quiet>
          </div>
        </>
      )}
    </DecisionCardSurface>
  );
}

/** The line in the text that is left of a proposal. */
function LentLine({ title, note }: { readonly title: string; readonly note: string }) {
  return (
    <p data-slot="bot-lend-settled" className="m-0 text-body leading-5 text-fg-subtle">
      <span className="font-medium text-fg-muted">Lent</span> {title}{" "}
      <span className={SMALL}>{note}</span>
    </p>
  );
}

interface LendTaskCardProps {
  readonly view: LendTaskView;
  readonly onSave: SaveTaskWords;
  readonly onTakeBack: () => void;
  readonly onOpenTerminal: () => void;
  readonly onLendAgain: () => void;
  readonly onCancelTask: () => void;
}

/** The Task that a Bot wrote from the conversation in a Lent terminal. It can be changed any time. */
function LendTaskCard({
  view,
  onSave,
  onTakeBack,
  onOpenTerminal,
  onLendAgain,
  onCancelTask,
}: LendTaskCardProps) {
  const [editing, setEditing] = useState(false);
  const off = view.offline !== undefined;
  return (
    <Surface aria-label={`Task: ${view.phase === "reading" ? view.what : view.title}`}>
      <header data-slot="bot-lend-card-head" className="flex items-center gap-2 text-fg-subtle">
        <span className="min-w-0 flex-1 truncate">{view.what}</span>
        <span className={cn("flex-none tabular-nums", SMALL)}>{view.time}</span>
      </header>
      {editing ? (
        <TaskFields view={view} onSave={onSave} onDone={() => setEditing(false)} />
      ) : (
        <>
          {view.phase === "reading" ? (
            <p role="status" className="m-0 mt-2.5 text-body-lg leading-5.25">
              <span className="chat-light">Reading the conversation</span>
            </p>
          ) : (
            <TaskWords view={view} />
          )}
          {view.says && <Effect role="status">{view.says}</Effect>}
          {view.offline && <Offline text={view.offline} />}
          <Footer>
            {view.phase === "ended" ? (
              <>
                <Action disabled={off} onClick={onLendAgain}>
                  Lend again…
                </Action>
                <Action disabled={off} onClick={onCancelTask}>
                  Cancel Task…
                </Action>
              </>
            ) : (
              <>
                {view.phase === "written" && (
                  <Action disabled={off} onClick={() => setEditing(true)}>
                    Edit
                  </Action>
                )}
                <Action disabled={off} onClick={onTakeBack}>
                  Take back
                </Action>
              </>
            )}
            <Quiet onClick={onOpenTerminal}>Open terminal</Quiet>
          </Footer>
        </>
      )}
    </Surface>
  );
}

export { LendProposalCard, LendTaskCard, LentLine };
export type { LendProposalCardProps, LendTaskCardProps };
