import type { LendTaskView, LentTerminal, ProposalView } from "@sigo/bots/contract";
import type { SaveTaskWords } from "@sigo/bots/headless";
import { useState } from "react";

import { AgentMark } from "./agent-mark.tsx";
import { TaskFields } from "./bot-lend-card-fields.tsx";
import {
  About,
  Action,
  Effect,
  Footer,
  Offline,
  Quiet,
  SMALL,
  Surface,
  TaskWords,
  Title,
} from "./bot-lend-card-parts.tsx";
import { Button } from "./button.tsx";
import { cn } from "./lib/utils.ts";

// What a Bot shows in its conversation about terminals that it looks after (board BotLendCard,
// design decision 0209). None of it asks for something, so only `Save` is a filled button.

/** Terminals that a Bot offers to look after. Nothing is lent until the person presses `Lend`. */
function LendProposalCard({
  view,
  onLend,
  onDismiss,
  onNewTerminal,
}: {
  readonly view: ProposalView;
  readonly onLend: (terminal: LentTerminal) => void;
  readonly onDismiss: () => void;
  readonly onNewTerminal: () => void;
}) {
  if (view.kind === "settled")
    return (
      <p data-slot="bot-lend-settled" className="m-0 text-body leading-5 text-fg-subtle">
        <span className="font-medium text-fg-muted">Lent</span> {view.title}{" "}
        <span className={SMALL}>{view.note}</span>
      </p>
    );
  return (
    <Surface aria-label={view.title}>
      <Title>{view.title}</Title>
      <About>{view.about}</About>
      {view.kind === "none" ? (
        <Footer>
          <Action onClick={onNewTerminal}>New terminal…</Action>
        </Footer>
      ) : (
        <>
          <ul className="m-0 mt-3 flex list-none flex-col p-0 text-body-lg leading-5.25">
            {view.rows.map((row) => (
              <li
                key={row.key}
                className={cn(
                  "flex gap-3 py-2",
                  row.note || row.problem ? "items-start" : "items-center",
                )}
              >
                <AgentMark agent={row.agent} fallback="agent" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium wrap-anywhere">{row.title}</span>
                  <span className="text-body leading-5 text-fg-muted">{row.place}</span>
                  {row.note && <span className="text-body leading-5 text-pretty">{row.note}</span>}
                  {row.problem && (
                    <span role="status" className="text-body leading-5 text-danger">
                      {row.problem}
                    </span>
                  )}
                </span>
                <Button
                  type="button"
                  size="small"
                  aria-label={`Lend ${row.title}`}
                  disabled={row.off}
                  className="h-7 px-3.5"
                  onClick={() => onLend(row.terminal)}
                >
                  Lend
                </Button>
              </li>
            ))}
          </ul>
          {view.others && <Effect>{view.others}</Effect>}
          {view.offline && <Offline text={view.offline} />}
          <Footer>
            <Quiet disabled={view.offline !== undefined} onClick={onDismiss}>
              None of these
            </Quiet>
          </Footer>
        </>
      )}
    </Surface>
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

export { LendProposalCard, LendTaskCard };
export type { LendTaskCardProps };
