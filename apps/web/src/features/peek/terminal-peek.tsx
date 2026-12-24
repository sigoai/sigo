import { queryKeys, useStore } from "@sigo/state/react";
import { readFinishedScreen } from "@sigo/terminals/client";
import { tabLabel, type TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import {
  AgentMark,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  waitedLabel,
} from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { terminalRouteLink } from "../environment/computer-links.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useTerminalInboxEntry } from "../inbox/use-terminal-inbox-entry.ts";
import { isComposingKey } from "../keyboard/shortcuts.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { usePanesInFront } from "../workbench/panes-context.ts";
import { TerminalScreen, useTerminalSession } from "../workbench/terminal-screen.tsx";
import { TerminalStatus } from "../workbench/terminal-status.tsx";
import { PeekSheet } from "./peek-sheet.tsx";
import type { TerminalPeekTarget } from "./peek-slot.tsx";

/** The last screen of a terminal whose program has exited. */
function FinishedScreen({ reference }: { reference: TerminalReference }) {
  const { client } = useEnvironmentContext();
  const { coreId, terminalId } = reference;
  const { data, isPending } = useQuery({
    queryKey: queryKeys.environment(environmentKey(client.target), "finished", coreId, terminalId),
    queryFn: ({ signal }) => readFinishedScreen(client.rpc, reference, signal),
  });
  if (isPending) return null;
  if (data)
    return (
      <pre
        role="region"
        aria-label="Last screen"
        // A focusable region scrolls with the keyboard.
        tabIndex={0}
        className="m-0 min-h-0 flex-1 overflow-auto bg-surface-terminal px-4 py-2 font-mono text-body text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {data}
      </pre>
    );
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyTitle>This terminal has ended</EmptyTitle>
        <EmptyDescription>The computer no longer has its last screen.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function PeekedTerminal({ reference, close }: { reference: TerminalReference; close: () => void }) {
  const { client } = useEnvironmentContext();
  const { core, openAsPane } = usePanesInFront();
  const { terminalId } = reference;
  const session = useTerminalSession(reference, false);
  const controlled = useStore(session.store, (state) => state.controlled);
  const stopped = useStore(
    session.store,
    ({ link }) => link.kind === "stopped" && link.problem === "ended",
  );
  const record = core.terminals.find((each) => each.terminalId === terminalId);
  const finished = stopped || record?.state === "finished";
  const entry = useTerminalInboxEntry(client, reference) ?? undefined;
  const parent = useTerminalInboxEntry(client, entry?.parent ?? reference);
  const title = entry?.title || tabLabel({ panes: [terminalId] }, core.terminals);
  const now = useNow(finished);
  const [placing, setPlacing] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // The first key takes control, without a click before it.
  useEffect(() => {
    if (!finished) session.focus();
  }, [session, finished]);

  function place() {
    setPlacing(true);
    void openAsPane(terminalId)
      .then((placed) => placed && close())
      .finally(() => setPlacing(false));
  }
  /** Escape leaves a terminal that this page only observes, instead of taking control of it. */
  function leave(event: KeyboardEvent) {
    if (event.key !== "Escape" || controlled || isComposingKey(event.nativeEvent)) return;
    if (
      !(event.target instanceof Element) ||
      !event.target.matches("[aria-label='Terminal input']")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }
  const since = waitedLabel(record?.finishedAt ?? null, now);
  const finishedText = [
    since === "just now" || !since ? `Finished ${since}`.trim() : `Finished ${since} ago`,
    record?.exitCode ? `code ${record.exitCode}` : "",
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <PeekSheet
      slot="terminal-peek"
      label={title}
      width="fill"
      escapeCloses={finished || !controlled}
      header={
        <>
          <AgentMark
            agent={entry?.agent ?? (record?.program?.agent ? record.program.key : null)}
            fallback="shell"
          />
          <h2 className="m-0 min-w-0 truncate text-body font-semibold">{title}</h2>
          {entry?.parent && parent && (
            <Link
              {...terminalRouteLink(entry.parent)}
              title={`Open ${parent.title}`}
              className="min-w-0 truncate text-body text-fg-subtle! no-underline! hover:text-fg!"
            >
              for {parent.title}
            </Link>
          )}
          <div className="ms-auto flex min-w-0 flex-none items-center gap-2">
            {finished ? (
              <span role="status" className="flex-none text-label text-fg-muted">
                {finishedText}
              </span>
            ) : (
              <TerminalStatus session={session} observing="Observing. Type to take over." />
            )}
            <Button
              type="button"
              variant="ghost"
              size="small"
              disabled={placing || finished}
              onClick={place}
            >
              Open as pane
            </Button>
            <button
              type="button"
              aria-label="Close"
              title="Close"
              onClick={close}
              className={iconButtonClass}
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
        </>
      }
    >
      <div ref={body} onKeyDownCapture={leave} className="flex min-h-0 flex-1 flex-col">
        {finished ? (
          <FinishedScreen reference={reference} />
        ) : (
          <TerminalScreen session={session} frame={body} focused={false} />
        )}
      </div>
    </PeekSheet>
  );
}

/** A terminal that no pane shows, over the panes (decision 0081). It opens Observing. */
export function TerminalPeek({ target, close }: { target: TerminalPeekTarget; close: () => void }) {
  const { reference } = target;
  return <PeekedTerminal key={JSON.stringify(reference)} reference={reference} close={close} />;
}
