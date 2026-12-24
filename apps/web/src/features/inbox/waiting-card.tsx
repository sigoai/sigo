import { permissionPromptCard } from "@sigo/conversations/headless";
import { QUICK_REPLY_KEYS, type InboxEntry, type QuickReplyKey } from "@sigo/terminals/contract";

import { AgentMark, Button, RequestCard } from "../../ui/index.ts";
import { useOpenTerminalPane } from "../environment/use-open-terminal-pane.ts";
import { useAccountInbox } from "./account-inbox.ts";
import { requestId } from "./held-answers.ts";
import { entryFolder } from "./inbox-view.ts";

function isReplyKey(key: string): key is QuickReplyKey {
  return (QUICK_REPLY_KEYS as readonly string[]).includes(key);
}

/** The options with their words, when the computer could read every one of them (rule A4). */
function readOptions({ permission, request }: InboxEntry) {
  if (!permission || !request || permission.options.length === 0) return undefined;
  const card = permissionPromptCard(requestId(request), permission);
  return card.options.every(({ key, text }) => isReplyKey(key) && text.trim() !== "")
    ? card
    : undefined;
}

/** An agent that needs you, on the first page: who asks, where, since when, and the options (A1). */
export function WaitingCard({
  entry,
  computer,
  problem,
}: {
  entry: InboxEntry;
  computer: string;
  /** Why the last answer did not get through. */
  problem: string | undefined;
}) {
  const { answers, mark, now } = useAccountInbox();
  const openTerminal = useOpenTerminalPane();
  const { request } = entry;
  const readable = readOptions(entry);
  function open() {
    openTerminal(entry.reference);
    if (!entry.mark.read) mark(entry, "read");
  }
  function answer(key: string) {
    const option = readable?.options.find((item) => item.key === key);
    if (!request || !option || !isReplyKey(key)) return;
    answers.hold({ request, key, text: option.text, whose: `${entry.title} on ${computer}` });
  }
  return (
    <li
      aria-label={entry.title}
      data-slot="waiting-card"
      data-terminal-id={entry.reference.terminalId}
      className="ring-hairline flex flex-col gap-2 rounded-card bg-surface-card px-3 py-3 shadow-rest ring-line-hair"
    >
      <div className="flex min-w-0 items-center gap-2 px-1">
        <AgentMark agent={entry.agent} fallback="agent" />
        <span className="min-w-0 truncate text-body font-medium text-fg">{entry.title}</span>
        <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">
          {[entryFolder(entry), computer].filter(Boolean).join(" · ")}
        </span>
      </div>
      {problem && (
        <p role="alert" className="m-0 px-1 text-label text-danger">
          {problem}
        </p>
      )}
      {entry.state === "error" ? (
        <div className="flex flex-col items-start gap-2 px-1">
          <p className="m-0 text-body text-fg">
            {entry.message ?? "The agent stopped on an error."}
          </p>
          <Button type="button" variant="secondary" size="small" onClick={open}>
            Open terminal
          </Button>
        </div>
      ) : (
        <>
          <RequestCard
            waitedSince={entry.since}
            now={now}
            question={readable?.question ?? entry.permission?.question ?? entry.message ?? ""}
            {...(readable
              ? { options: readable.options, tool: readable.tool }
              : { inTerminal: true })}
            onKey={answer}
            onTerminal={open}
          />
          {readable && (
            <Button
              type="button"
              variant="ghost"
              size="small"
              className="self-start"
              onClick={open}
            >
              Open terminal
            </Button>
          )}
        </>
      )}
    </li>
  );
}
