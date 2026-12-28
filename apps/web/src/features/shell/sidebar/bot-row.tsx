import type { BotSummary, FirstBot } from "@sigo/bots/contract";
import type { AccountLocalTask } from "@sigo/bots/headless";
import { Link } from "@tanstack/react-router";
import { EyeOff, ListChecks, Trash2 } from "lucide-react";

import {
  BotAvatar,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  StatusDot,
  UnreadTitle,
} from "../../../ui/index.ts";
import { botLink, firstBotLink } from "../../bots/bot-links.ts";
import type { BotRowState } from "../../bots/bot-row-state.ts";
import { elapsed } from "../../inbox/elapsed.ts";
import { secondLineClass, twoLineRowClass } from "./sidebar-row.ts";

const BOT_ROW = cn(twoLineRowClass, "min-h-12 gap-2.5");

/** A Bot: its name, and under it what it asks or does now (DeskNavigation `place=bots`). */
export function BotRow({
  bot,
  state,
  selected,
  now,
  onHide,
  onDelete,
}: {
  bot: BotSummary;
  state: BotRowState;
  selected: boolean;
  now: number;
  onHide: () => void;
  /** Undefined while its computer cannot be asked to. */
  onDelete: (() => void) | undefined;
}) {
  const { line, status, since, quiet } = state;
  const unread = bot.unread && !selected;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Link
          {...botLink(bot.environmentId, bot.id)}
          data-slot="bot-row"
          data-bot-id={bot.id}
          data-status={status ?? (quiet ? "quiet" : "idle")}
          aria-current={selected ? "page" : undefined}
          title={`${bot.name}\n${line}`}
          className={cn(BOT_ROW, "data-[state=open]:bg-fill-hover")}
        >
          <BotAvatar
            seed={bot.avatar.seed}
            tone={bot.avatar.tone}
            size="md"
            muted={quiet}
            aria-hidden="true"
            className="size-6"
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1.5">
              <UnreadTitle
                unread={unread}
                className={cn("flex-1 font-medium", quiet ? "text-fg-muted" : "text-fg")}
              >
                {bot.name}
              </UnreadTitle>
              {since !== undefined && (
                <span
                  className={cn(
                    "flex-none text-label tabular-nums",
                    selected ? "text-fg-muted" : "text-fg-subtle",
                  )}
                >
                  {elapsed(since, now)}
                </span>
              )}
              {status && (
                <>
                  <span className="sr-only">
                    {status === "attention" ? "Needs you" : "Working"}
                  </span>
                  <StatusDot status={status} pingKey={`bot:${bot.id}`} spin />
                </>
              )}
            </span>
            <span data-slot="bot-line" className={secondLineClass}>
              {line}
            </span>
          </span>
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onHide}>
          <EyeOff aria-hidden="true" />
          Hide
        </ContextMenuItem>
        <ContextMenuItem variant="destructive" disabled={!onDelete} onSelect={() => onDelete?.()}>
          <Trash2 aria-hidden="true" />
          Delete…
          {!onDelete && (
            <span className="ml-auto pl-4 text-label text-fg-subtle">Computer offline</span>
          )}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The Bot that the first message makes there. Its page is this row's only use. */
export function FirstBotRow({
  environmentId,
  bot,
  selected,
}: {
  environmentId: string;
  bot: FirstBot;
  selected: boolean;
}) {
  return (
    <Link
      {...firstBotLink(environmentId)}
      data-slot="first-bot-row"
      aria-current={selected ? "page" : undefined}
      className={BOT_ROW}
    >
      <BotAvatar
        seed={bot.avatar.seed}
        tone={bot.avatar.tone}
        size="md"
        aria-hidden="true"
        className="size-6"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-fg">{bot.name}</span>
        <span className={secondLineClass}>Nothing to do</span>
      </span>
    </Link>
  );
}

const OWN_TASK_LINE = {
  question: "An agent asks you",
  guardrail: "An agent asks you",
  review: "Ready to review",
  failure: "Failed",
  kept_worktree: "Its worktree is still there",
} as const satisfies Record<AccountLocalTask["waitsFor"], string>;

/** A Task that the person supervises without a Bot. It counts here, and its card opens over the page. */
export function OwnTaskRow({
  task,
  now,
  onOpen,
}: {
  task: AccountLocalTask;
  now: number;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-slot="own-task-row"
      aria-haspopup="dialog"
      title={task.title}
      onClick={onOpen}
      className={cn(BOT_ROW, "cursor-pointer border-0 bg-transparent")}
    >
      <span className="grid size-6 flex-none place-items-center text-fg-subtle">
        <ListChecks aria-hidden="true" className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate font-medium text-fg">{task.title}</span>
          <span className="flex-none text-label text-fg-subtle tabular-nums">
            {elapsed(task.since, now)}
          </span>
          <span className="sr-only">Needs you</span>
          <StatusDot status="attention" />
        </span>
        <span className={secondLineClass}>{OWN_TASK_LINE[task.waitsFor]}</span>
      </span>
    </button>
  );
}
