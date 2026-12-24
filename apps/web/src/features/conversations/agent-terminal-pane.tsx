import { chatAgentName } from "@sigo/conversations/headless";
import { useStore } from "@sigo/state/react";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ChatNotice } from "../../ui/index.ts";
import { ViewSwitch } from "../../ui/view-switch.tsx";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { ChatImage } from "../files/chat-image.tsx";
import { useNamedFiles } from "../files/terminal-files.ts";
import { useTerminalInboxEntry } from "../inbox/use-terminal-inbox-entry.ts";
import { TerminalPane, type TerminalPaneSlots } from "../workbench/terminal-pane.tsx";
import { useChatActivity } from "./chat-activity.ts";
import { ChatBody } from "./chat-body.tsx";
import { answerNotice } from "./chat-notices.ts";
import { useChatRequest } from "./use-chat-request.ts";
import { useChatUsage } from "./use-chat-usage.ts";
import { UNREPORTED, useTerminalChat, type TerminalChat } from "./use-terminal-chat.ts";

const VIEWS = [
  { value: "terminal", label: "Terminal" },
  { value: "chat", label: "Chat" },
] as const;

/** Chat over its terminal. Mounted only while it shows, so nothing here runs for a terminal nobody reads as Chat. */
function TerminalChatView({
  client,
  reference,
  chat,
  reported,
  shown,
  focused,
  notice,
  onNotice,
}: {
  readonly client: EnvironmentClient;
  readonly reference: TerminalReference;
  readonly chat: TerminalChat;
  readonly reported: InboxEntry | null | undefined;
  /** False behind the tab in front: Chat keeps its place, and asks the computer nothing. */
  readonly shown: boolean;
  /** The user asked for Chat just now, so typing goes to its message field (rule A16). */
  readonly focused: boolean;
  readonly notice: ChatNotice | undefined;
  readonly onNotice: (notice: ChatNotice | undefined) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) root.current?.querySelector("textarea")?.focus();
  }, [focused]);
  const { conversation } = chat;
  const entries = conversation.status === "open" ? conversation.entries : undefined;
  const request = useChatRequest({
    client,
    entry: reported ?? undefined,
    attention: reported?.state === "needs_you" ? { since: reported.since } : undefined,
    enabled: shown,
    entries,
    answer: chat.agent.answer,
    onOutcome: (outcome) => onNotice(outcome === "sent" ? undefined : answerNotice(outcome)),
  });
  const activity = useChatActivity(reported ?? undefined, entries ?? [], shown);
  const named = useNamedFiles(reference);
  const cwd = reported?.cwd ?? undefined;
  const usage = useChatUsage(client, reference.coreId, reported?.agent, shown);
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <ChatBody
        state={conversation}
        request={request}
        activity={activity}
        agent={chat.agent}
        detailed={chat.detailed}
        onDetailed={chat.setDetailed}
        agentName={chatAgentName(reported?.agent)}
        agentApp={reported?.agent}
        where={{ folder: cwd }}
        files={
          named && {
            onOpenFile: named.openNamed(cwd),
            searchFiles: named.search(cwd),
            renderImage: (path) => (
              <ChatImage files={named.files} reference={reference} path={path} />
            ),
          }
        }
        usage={usage}
        draftSlot={chat.draftSlot}
        notice={notice}
        onNotice={onNotice}
        onTerminal={() => chat.setView("terminal")}
        onNeedsTerminal={chat.detourToTerminal}
        onRetry={chat.retry}
      />
    </div>
  );
}

/**
 * A terminal, with its agent's Chat behind a switch in the title row when Chat can follow that agent. Give it a `key`
 * of its reference: the view choice and the terminal session belong to one terminal.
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
  const chat = useTerminalChat(
    client,
    reference,
    reported === undefined ? UNREPORTED : (reported?.agent ?? null),
    reported === null ? null : reported?.state,
  );
  // Kept with the draft: a message can fail after the user left Chat or the page.
  const { draftSlot } = chat;
  const notice = useStore(
    {
      subscribe: draftSlot.subscribe,
      getState: draftSlot.notice,
      getInitialState: draftSlot.notice,
    },
    (current) => current,
  );
  const [switched, setSwitched] = useState(false);
  return (
    <TerminalPane
      {...slots}
      reference={reference}
      title={title}
      actions={
        chat.available || chat.view === "chat" || actions ? (
          <>
            {(chat.available || chat.view === "chat") && (
              <ViewSwitch
                views={VIEWS}
                view={chat.view}
                onView={(view) => {
                  setSwitched(true);
                  chat.setView(view);
                }}
              />
            )}
            {actions}
          </>
        ) : undefined
      }
      overlay={
        chat.view === "chat" ? (
          <TerminalChatView
            client={client}
            reference={reference}
            chat={chat}
            reported={reported}
            shown={slots.shown ?? true}
            focused={switched}
            notice={notice}
            onNotice={draftSlot.notify}
          />
        ) : undefined
      }
    />
  );
}
