import {
  WAITING_BOT_CONVERSATION,
  formatBotRelativeTime,
  isBotWorking,
  partitionSidebarBots,
  type BotSummary,
} from "@sigo/bots/contract";
import type { BotListStatus } from "@sigo/bots/headless";
import { Link } from "@tanstack/react-router";
import { Eye, Pause, Plus } from "lucide-react";
import { useState } from "react";

import {
  BotAvatar,
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Skeleton,
  StatusDot,
  UnreadTitle,
  type SplitSidebarSection,
} from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { useSettingsLink } from "../settings/use-settings-link.ts";
import { botLink } from "./bot-links.ts";
import type { EnvironmentBotPresenceMeta, UnavailableBots } from "./bots-api.ts";
import { BotMenu, type BotActions } from "./delete-bot.tsx";

function BotRow({
  bot,
  selected,
  now,
  row = 0,
  presence,
  actions,
}: {
  bot: BotSummary;
  actions: BotActions | undefined;
  selected: boolean;
  now: number;
  /** Its place in the list. */
  row?: number;
  presence?: EnvironmentBotPresenceMeta | undefined;
}) {
  const isQuotaExhausted =
    bot.status === "quota_exhausted" ||
    Boolean(bot.runtime === "cloud" && presence?.quotaExhausted);
  const isLocalOffline = bot.runtime === "local" && Boolean(presence?.offline) && !isQuotaExhausted;
  const isPaused = bot.status === "paused" || isQuotaExhausted;
  const isMuted = isPaused || isLocalOffline;
  const working = isBotWorking(bot, {
    online: !presence?.offline,
    quotaExhausted: isQuotaExhausted,
  });
  const unread = bot.unread && !selected;
  const computerName = presence?.computerName || "Computer";
  const queuedCount = presence?.queuedCount ?? 0;
  const tooltip = isQuotaExhausted
    ? "Paused · cloud time used up today"
    : isLocalOffline
      ? queuedCount > 0
        ? `${computerName} offline · ${queuedCount} queued`
        : `${computerName} offline`
      : bot.lastMessagePreview || (isPaused ? "Paused" : "Ready");
  const timeLabel = formatBotRelativeTime(bot.lastActivityAt, now);

  const link = (
    <Link
      // Its count says that something waits, so the row leads to it (decision 0238).
      {...botLink(
        bot.environmentId,
        bot.id,
        bot.needsYouCount > 0 ? WAITING_BOT_CONVERSATION : undefined,
      )}
      data-slot="bot-row"
      data-bot-id={bot.id}
      data-status={isQuotaExhausted ? "quota_exhausted" : isLocalOffline ? "offline" : bot.status}
      data-unread={unread ? "true" : "false"}
      activeProps={{ "aria-current": selected ? "page" : "false" }}
      aria-label={`${bot.name}${isQuotaExhausted ? ", paused, cloud time used up today" : isLocalOffline ? `, ${computerName} offline` : isPaused ? ", paused" : working ? ", working" : ""}${unread ? ", unread" : ""}`}
      aria-description={tooltip}
      title={tooltip}
      className={cn(
        "flex h-7.5 items-center gap-2 rounded-row px-2 text-body no-underline! transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
        selected
          ? "bg-fill-selected text-fg!"
          : isMuted
            ? "text-fg-muted! hover:bg-fill-hover"
            : "text-fg! hover:bg-fill-hover",
      )}
    >
      <BotAvatar
        seed={bot.avatar.seed}
        tone={bot.avatar.tone}
        size="sm"
        muted={isMuted}
        working={working}
        row={row}
        className="-mx-px size-5"
      />
      {/* Decision 0163: one weight per row state, 500 when the Bot needs you or is unread; selection is the fill. */}
      <UnreadTitle
        unread={unread}
        className={cn("min-w-0 flex-1 truncate", bot.needsYouCount > 0 && "font-medium")}
      >
        {bot.name}
      </UnreadTitle>
      {/* With reduced motion the mark is still, so a solid dot says it (decision 0269). */}
      {working && (
        <StatusDot status="active" variant="dot" className="hidden motion-reduce:block" />
      )}
      {isLocalOffline && (
        <span
          aria-hidden="true"
          data-slot="bot-offline-dot"
          className="size-1.5 flex-none rounded-capsule border border-fg-subtle"
        />
      )}
      {isPaused && (
        <Pause
          aria-label="Paused"
          role="img"
          className="size-3 flex-none fill-current text-fg-subtle"
        />
      )}
      {bot.needsYouCount > 0 ? (
        <span
          aria-label={`${bot.needsYouCount} ${bot.needsYouCount === 1 ? "item needs you" : "items need you"}`}
          className="h-4.5 min-w-4.5 flex-none text-right text-caption leading-4.5 font-semibold text-status-attention"
        >
          {bot.needsYouCount}
        </span>
      ) : (
        <span className={cn("flex-none text-label", selected ? "text-fg-muted" : "text-fg-subtle")}>
          {timeLabel}
        </span>
      )}
    </Link>
  );
  return (
    <BotMenu bot={bot} selected={selected} offline={Boolean(presence?.offline)} actions={actions}>
      {link}
    </BotMenu>
  );
}

function DashedNewBotIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeDasharray="3 2.4"
      aria-hidden="true"
      className="flex-none"
    >
      <circle cx="16" cy="16" r="14" />
      <path d="M16 10v12M10 16h12" strokeDasharray="none" strokeLinecap="round" />
    </svg>
  );
}

/** The step outside this browser, when trying again cannot help before it is done. */
function firstStep({ problem, computerName }: UnavailableBots): string | undefined {
  if (problem === "needsFix") return `Run sigo doctor on ${computerName} to fix it.`;
  if (problem === "needsUpdate") return `Update Sigo on ${computerName} to use them.`;
  return undefined;
}

function BotsUnavailable({ bots }: { readonly bots: UnavailableBots }) {
  const note = firstStep(bots);
  return (
    <div role="status" title={bots.computerName} className="flex flex-col px-2 pb-1">
      <div className="flex min-h-7.5 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-body text-fg-muted">Bots unavailable</span>
        <Button size="small" onClick={bots.retry}>
          Try again
        </Button>
      </div>
      {note && <p className="m-0 text-label text-pretty text-fg-muted">{note}</p>}
    </div>
  );
}

/** Content inside the sidebar `Bots` section (DeskShell `bots` axis, Decisions 0051 / 0080). */
export function BotsSidebarContent({
  bots,
  status,
  onRetry,
  presenceByEnv,
  unavailable,
  selectedBotId,
  signedOut = false,
  actions,
  onNewBot,
}: {
  bots: readonly BotSummary[];
  /** What an empty list means. Bots that are known show in every status. */
  status: BotListStatus;
  onRetry: () => void;
  presenceByEnv?: ReadonlyMap<string, EnvironmentBotPresenceMeta> | undefined;
  /** Computers that are online while their Bots are not. */
  unavailable?: readonly UnavailableBots[] | undefined;
  selectedBotId: string | undefined;
  /** Signed-out account state (decision 0080): hide Bots and render one quiet link to Settings -> Account. */
  signedOut?: boolean;
  actions?: BotActions;
  /** Undefined while no computer can make a Bot. */
  onNewBot: (() => void) | undefined;
}) {
  const [pausedExpanded, setPausedExpanded] = useState(false);
  const now = useNow(!signedOut && bots.length > 0);
  const accountSettings = useSettingsLink("account");

  if (signedOut) {
    return (
      <Link
        {...accountSettings}
        data-slot="bots-signed-out-signin"
        className="flex h-7.5 w-full items-center gap-2 rounded-row px-2 text-body text-fg-subtle! no-underline transition-colors outline-none hover:bg-fill-hover hover:text-fg-muted! focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <DashedNewBotIcon />
        <span>Sign in to create Bots</span>
      </Link>
    );
  }

  const notices = (unavailable ?? []).map((item) => (
    <BotsUnavailable key={item.environmentId} bots={item} />
  ));

  if (bots.length === 0 && status === "loading")
    return (
      <>
        {notices}
        <div role="status" aria-label="Loading Bots" className="flex h-7.5 items-center gap-2 px-2">
          <Skeleton className="size-4.5 flex-none rounded-capsule" />
          <Skeleton className="h-3 w-24" />
        </div>
      </>
    );

  if (bots.length === 0 && status === "failed")
    return (
      <>
        {notices}
        <div role="status" className="flex items-center gap-2 px-2 py-1 text-label text-fg-subtle">
          <span className="min-w-0 flex-1">Could not load your Bots</span>
          <Button type="button" variant="secondary" size="small" onClick={onRetry}>
            Try again
          </Button>
        </div>
      </>
    );

  if (bots.length === 0 && status === "locked" && !onNewBot)
    return (
      <>
        {notices}
        <p className="m-0 px-2 py-1 text-label text-fg-subtle">Open a computer to see its Bots</p>
      </>
    );

  if (bots.length === 0) {
    if (notices.length > 0) return notices;
    if (!onNewBot)
      return (
        <p className="m-0 px-2 py-1 text-label text-fg-subtle">Agents that work on their own.</p>
      );
    return (
      <button
        type="button"
        data-slot="bots-empty-new"
        onClick={onNewBot}
        className="flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-body text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <DashedNewBotIcon />
        <span>New Bot</span>
      </button>
    );
  }

  const { visible, pausedFolded } = partitionSidebarBots(bots, selectedBotId);

  return (
    <div className="flex flex-col gap-0.5">
      {notices}
      {visible.map((bot, row) => (
        <BotRow
          key={bot.id}
          bot={bot}
          actions={actions}
          row={row}
          selected={bot.id === selectedBotId}
          now={now}
          presence={presenceByEnv?.get(bot.environmentId)}
        />
      ))}
      {pausedFolded.length > 0 && (
        <>
          <button
            type="button"
            data-slot="bots-paused-toggle"
            aria-expanded={pausedExpanded}
            onClick={() => setPausedExpanded((open) => !open)}
            className="flex h-6.5 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-label text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <span className="grid w-4.5 flex-none place-items-center">
              <Pause aria-hidden="true" className="size-3 fill-current" />
            </span>
            <span>{pausedExpanded ? "Collapse paused" : `Paused ${pausedFolded.length}`}</span>
          </button>
          {pausedExpanded &&
            pausedFolded.map((bot) => (
              <BotRow
                key={bot.id}
                bot={bot}
                actions={actions}
                selected={bot.id === selectedBotId}
                now={now}
                presence={presenceByEnv?.get(bot.environmentId)}
              />
            ))}
        </>
      )}
    </div>
  );
}

/** Build the collapsible `SplitSidebarSection` descriptor for the sidebar `Bots` section. */
export function buildBotsSidebarSection({
  bots,
  status,
  onRetry,
  presenceByEnv,
  unavailable,
  selectedBotId,
  signedOut = false,
  open,
  onOpenChange,
  onNewBot,
  onHide,
  onShow,
}: {
  bots: readonly BotSummary[];
  /** What an empty list means. Bots that are known show in every status. */
  status: BotListStatus;
  onRetry: () => void;
  presenceByEnv?: ReadonlyMap<string, EnvironmentBotPresenceMeta> | undefined;
  /** Computers that are online while their Bots are not. */
  unavailable?: readonly UnavailableBots[] | undefined;
  selectedBotId: string | undefined;
  signedOut?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Undefined while no computer can make a Bot. */
  onNewBot: (() => void) | undefined;
  onHide: (id: string) => void;
  onShow: (() => void) | undefined;
}): SplitSidebarSection {
  return {
    slot: "sidebar-bots",
    title: "Bots",
    open,
    onOpenChange,
    ...(signedOut
      ? {}
      : {
          wrapHeader: (header: React.ReactNode) => (
            <ContextMenu>
              {/* The header keeps the hover fill while its menu is open (decision 0166). */}
              <ContextMenuTrigger asChild className="rounded-row data-[state=open]:bg-fill-hover">
                {header}
              </ContextMenuTrigger>
              <ContextMenuContent>
                {onNewBot && (
                  <ContextMenuItem onSelect={onNewBot}>
                    <Plus aria-hidden="true" />
                    New Bot
                  </ContextMenuItem>
                )}
                {onShow && (
                  <ContextMenuItem onSelect={onShow}>
                    <Eye aria-hidden="true" />
                    Show hidden Bots
                  </ContextMenuItem>
                )}
              </ContextMenuContent>
            </ContextMenu>
          ),
        }),
    action: bots.length > 0 && onNewBot && (
      <button
        type="button"
        data-slot="bots-add-button"
        aria-label="New Bot"
        title="New Bot"
        onClick={onNewBot}
        className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </button>
    ),
    content: (
      <BotsSidebarContent
        bots={signedOut ? [] : bots}
        status={status}
        onRetry={onRetry}
        presenceByEnv={presenceByEnv}
        unavailable={signedOut ? undefined : unavailable}
        selectedBotId={selectedBotId}
        signedOut={signedOut}
        actions={{ newBot: onNewBot, hide: onHide }}
        onNewBot={onNewBot}
      />
    ),
  };
}
