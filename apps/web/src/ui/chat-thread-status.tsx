import { Folder, GitBranch, SquareTerminal, TriangleAlert } from "lucide-react";

import { AgentMark } from "./agent-mark.tsx";
import { Button } from "./button.tsx";
import type { ChatWhere } from "./chat-thread-types.ts";
import { cn } from "./lib/utils.ts";

// ChatThread's stand-ins for the message list (decision 0091): loading skeleton, the empty conversation, and the centred status message.

/** First page loading: a conversation-shaped skeleton, bottom-aligned like the list (decision 0091). */
export function ChatSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading conversation"
      className="mx-auto box-border flex min-h-0 w-full max-w-180 flex-1 flex-col justify-end gap-3.5 px-5 pt-5 pb-4"
    >
      <div className="h-9 w-[46%] self-end rounded-bubble bg-fill-faint" />
      <div className="flex flex-col gap-2">
        <div className="h-3 w-[92%] rounded-inner bg-fill-faint" />
        <div className="h-3 w-[84%] rounded-inner bg-fill-faint" />
        <div className="h-3 w-[58%] rounded-inner bg-fill-faint" />
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="h-5 w-[44%] rounded-row bg-fill-faint" />
        <div className="h-5 w-[36%] rounded-row bg-fill-faint" />
      </div>
      <div className="h-9 w-[30%] self-end rounded-bubble bg-fill-faint" />
      <div className="flex flex-col gap-2">
        <div className="h-3 w-[88%] rounded-inner bg-fill-faint" />
        <div className="h-3 w-[40%] rounded-inner bg-fill-faint" />
      </div>
    </div>
  );
}

/** The composer menus the empty conversation offers, by the key that opens each. */
export type ChatMenuKey = "/" | "@";

const MENU_PILLS: readonly { key: ChatMenuKey; label: string }[] = [
  { key: "/", label: "Commands and skills" },
  { key: "@", label: "Files and folders" },
];

const INTRO_TITLE = "What should we work on?";

/**
 * No conversation yet (ChatThread board, decisions 0119, 0148): unframed and centred in the pane, the agent's own mark,
 * one line, the agent, folder and branch by name, and its menus as quiet pills that put `/` or `@` into the composer.
 */
export function ChatIntro({
  agent,
  agentName,
  where,
  menus,
  onMenu,
}: {
  agent: string | null | undefined;
  agentName: string | undefined;
  where: ChatWhere | undefined;
  /** The menus the composer opens; a pill shows for each. */
  menus: readonly ChatMenuKey[];
  onMenu: (key: ChatMenuKey) => void;
}) {
  const folderName = where?.folder?.split(/[\\/]/).findLast(Boolean);
  const branch = where?.branch;
  return (
    <div className="mx-auto box-border flex min-h-0 w-full max-w-180 flex-1 flex-col justify-center px-5 pt-5 pb-4">
      <section
        role="status"
        aria-label={INTRO_TITLE}
        className="flex flex-col items-center gap-4 pb-12 text-center"
      >
        <AgentMark agent={agent} fallback="agent" aria-hidden className="size-8" />
        <div className="flex flex-col items-center gap-1.5">
          <span className="text-headline font-medium">{INTRO_TITLE}</span>
          {(agentName || folderName || branch) && (
            <span className="flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1 text-body leading-5 text-fg-subtle">
              {agentName && <span>{agentName}</span>}
              {folderName && (
                <span title={where?.folder} className="inline-flex items-center gap-1.25">
                  <Folder aria-hidden="true" strokeWidth={1.5} className="size-3.25 flex-none" />
                  {folderName}
                </span>
              )}
              {branch && (
                <span className="inline-flex items-center gap-1.25">
                  <GitBranch aria-hidden="true" strokeWidth={1.5} className="size-3.25 flex-none" />
                  {branch}
                </span>
              )}
            </span>
          )}
        </div>
        {menus.length > 0 && (
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            {MENU_PILLS.filter((pill) => menus.includes(pill.key)).map((pill) => (
              <button
                key={pill.key}
                type="button"
                onClick={() => onMenu(pill.key)}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-faint px-3 text-body text-fg-muted hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
              >
                <span
                  aria-hidden="true"
                  className="font-mono text-label leading-none text-fg-subtle"
                >
                  {pill.key}
                </span>
                {pill.label}
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

const STATUS_NOTICES = {
  unavailable: {
    Icon: SquareTerminal,
    title: "Chat isn't available for this terminal",
    detail: "The terminal view still works.",
  },
  error: {
    Icon: TriangleAlert,
    title: "Couldn't load this conversation",
    detail: "Reading the transcript failed. The terminal is unaffected.",
  },
} as const;

/** One centred message when Chat cannot show a conversation, then the way forward (decision 0091). */
export function ChatStatusNotice({
  status,
  detail,
  onRetry,
  onTerminal,
}: {
  status: keyof typeof STATUS_NOTICES;
  detail: string | undefined;
  onRetry: (() => void) | undefined;
  onTerminal: () => void;
}) {
  const notice = STATUS_NOTICES[status];
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-10 py-6 text-center"
    >
      <div className="grid size-10 place-items-center rounded-capsule bg-fill-faint">
        <notice.Icon
          aria-hidden="true"
          strokeWidth={1.75}
          className={cn("size-4.5", status === "error" ? "text-danger" : "text-fg-muted")}
        />
      </div>
      <div className="flex max-w-90 flex-col gap-0.5">
        <span className="text-body leading-5 font-medium">{notice.title}</span>
        <span className="text-body-sm text-fg-subtle">{detail ?? notice.detail}</span>
      </div>
      <div className="mt-0.5 flex items-center gap-1">
        {status === "error" && onRetry && (
          <Button variant="secondary" size="small" className="h-7 px-3" onClick={onRetry}>
            Try again
          </Button>
        )}
        <Button variant="link" size="small" className="h-7 px-3" onClick={onTerminal}>
          Open in terminal
        </Button>
      </div>
    </div>
  );
}
