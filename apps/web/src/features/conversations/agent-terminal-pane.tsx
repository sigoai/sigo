import { chatAgent } from "@sigo/conversations/contract";
import { useChat } from "@sigo/conversations/headless";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { MessageCircle, SquareTerminal } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ChatThread } from "../../ui/chat-thread.tsx";
import { ViewSwitch } from "../../ui/view-switch.tsx";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { ChatImage } from "../files/chat-image.tsx";
import { usePageVisible } from "../files/file-queries.ts";
import { useNamedFiles } from "../files/terminal-files.ts";
import { useTerminalInboxEntry } from "../inbox/use-terminal-inbox-entry.ts";
import { PaneLoan } from "../lending/loan-mark.tsx";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { TerminalPane, type TerminalPaneSlots } from "../workbench/terminal-pane.tsx";
import { environmentChat } from "./environment-chat.ts";
import { useChatView } from "./use-chat-view.ts";

const VIEWS = [
  { value: "terminal", label: "Terminal" },
  { value: "chat", label: "Chat" },
] as const;

const ROWS = 100;
const NARROW_ROWS = 30;
const NARROW = "(max-width: 767px)";

/** Chat over its terminal. Mounted only while it is chosen, and it asks the computer nothing while nobody can see it. */
function TerminalChat({
  client,
  reference,
  reported,
  shown,
  focused,
}: {
  readonly client: EnvironmentClient;
  readonly reference: TerminalReference;
  readonly reported: InboxEntry | null | undefined;
  /** False behind the tab in front. */
  readonly shown: boolean;
  readonly focused: boolean;
}) {
  const { client: chats, drafts, computer } = environmentChat(client);
  const { environmentId, coreId, terminalId } = reference;
  const [chat] = useState(() => chats.terminal(reference));
  const [rows] = useState(() => (matchMedia(NARROW).matches ? NARROW_ROWS : ROWS));
  const visible = usePageVisible();
  const snapshot = useChat(chat, visible && shown ? rows : undefined);
  const named = useNamedFiles(reference);
  const folder = reported?.cwd ?? undefined;
  return (
    <ChatThread
      chat={chat}
      snapshot={snapshot}
      app={reported?.agent ?? ""}
      agentName={chatAgent(reported?.agent)?.name ?? "the agent"}
      computer={computer()}
      folder={folder}
      files={
        named && {
          onOpenFile: named.openNamed(folder),
          onViewChanges: named.viewChanges,
          searchFiles: named.search(folder),
          renderImage: (path) => (
            <ChatImage files={named.files} reference={reference} path={path} />
          ),
        }
      }
      draftSlot={drafts.slot(JSON.stringify([environmentId, coreId, terminalId]))}
      focused={focused}
    />
  );
}

/**
 * A terminal, with its agent's Chat behind a switch in the title row when the agent has one. Give it a `key` of its
 * reference: the view choice and the terminal session belong to one terminal.
 */
export function AgentTerminalPane({
  reference,
  title,
  actions,
  ...slots
}: {
  readonly reference: TerminalReference;
  readonly title: string;
  /** More buttons of the page, after the switch. */
  readonly actions?: ReactNode;
} & Omit<TerminalPaneSlots, "actions" | "overlay">) {
  const { client } = useEnvironmentContext();
  const reported = useTerminalInboxEntry(client, reference);
  const { view, available, setView } = useChatView(
    client,
    reference,
    reported === undefined ? undefined : (reported?.agent ?? null),
  );
  const [switched, setSwitched] = useState(false);
  function show(next: "chat" | "terminal") {
    setSwitched(true);
    setView(next);
  }
  const label = view === "chat" ? "Show terminal" : "Show chat";
  const SwitchIcon = view === "chat" ? SquareTerminal : MessageCircle;
  return (
    <TerminalPane
      {...slots}
      reference={reference}
      title={title}
      actions={
        available || actions || reported?.loan ? (
          <>
            {reported?.loan && <PaneLoan entry={reported} loan={reported.loan} />}
            {available && slots.wrapTitle && slots.focused && (
              <button
                type="button"
                className={iconButtonClass}
                aria-label={label}
                title={label}
                onClick={() => show(view === "chat" ? "terminal" : "chat")}
              >
                <SwitchIcon className="size-4" aria-hidden="true" />
              </button>
            )}
            {available && !slots.wrapTitle && (
              <ViewSwitch views={VIEWS} view={view} onView={show} />
            )}
            {actions}
          </>
        ) : undefined
      }
      overlay={
        view === "chat" ? (
          <TerminalChat
            client={client}
            reference={reference}
            reported={reported}
            shown={slots.shown ?? true}
            // The person asked for Chat just now, so the keyboard goes there (rule A16).
            focused={switched}
          />
        ) : undefined
      }
    />
  );
}
