import {
  formatBotRelativeTime,
  type BotSummary,
  outsideMessages,
  type OutsideTranscript,
  type OutsideConversation,
} from "@sigo/bots/contract";
import {
  useOutsideConversation,
  type BotActionTarget,
  type OutsideWindow,
} from "@sigo/bots/headless";
import { useState } from "react";
import { useStickToBottom } from "use-stick-to-bottom";

import { BotAvatar, cn, Skeleton, StatusDot } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";
import { BOT_HOME_BAR_TITLE_CLASS, BotHomeCardBar } from "./bot-home-card.tsx";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BotSettingsNote,
  BotSettingsRowText,
  BotSettingsSection,
  ShowAllRow,
} from "./bot-settings-section.tsx";

export function OutsideList({
  botName,
  conversations,
  offline,
  all,
  onOpen,
  onShowAll,
}: {
  readonly botName: string;
  readonly conversations: readonly OutsideConversation[];
  readonly offline: boolean;
  readonly all: boolean;
  readonly onOpen: (id: string) => void;
  readonly onShowAll: () => void;
}) {
  const now = useNow();
  const sorted = [...conversations].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const rows = (
    <>
      {offline && (
        <BotSettingsNote>
          Computer offline. These are the conversations this device has.
        </BotSettingsNote>
      )}
      {!sorted.length && (
        <BotSettingsNote>What people ask {botName} in a chat app shows up here.</BotSettingsNote>
      )}
      {(all ? sorted : sorted.slice(0, 2)).map(
        ({ id, title, sourceLabel, ended, lastActivityAt, working }) => (
          <button
            key={id}
            type="button"
            className={cn(BOT_SETTINGS_ROW_BUTTON_CLASS, offline && "opacity-60")}
            onClick={() => onOpen(id)}
          >
            <BotSettingsRowText
              title={<bdi>{title}</bdi>}
              sub={
                <span className="truncate">
                  {ended && "Ended · "}
                  <bdi>{sourceLabel}</bdi>
                </span>
              }
            />
            {working && !offline && !ended ? (
              <span aria-label="Working" role="img">
                <StatusDot status="active" spin />
              </span>
            ) : (
              <span className="flex-none text-body text-fg-subtle">
                {formatBotRelativeTime(lastActivityAt, now)}
              </span>
            )}
          </button>
        ),
      )}
      {!all && sorted.length > 2 && (
        <ShowAllRow count={sorted.length} slot="bot-outside-show-all" onShow={onShowAll} />
      )}
    </>
  );
  return all ? rows : <BotSettingsSection label="Outside conversations">{rows}</BotSettingsSection>;
}

export function OutsidePage({
  bot,
  target,
  outside,
  offline,
  saved,
  onBack,
}: {
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  readonly outside: OutsideConversation;
  readonly offline: boolean;
  readonly saved: OutsideWindow | undefined;
  readonly onBack: () => void;
}) {
  const { transcript, loading, retry, stopping, stop, freshStart, notStopped } =
    useOutsideConversation(target, bot.id, outside, offline, saved);
  const [confirming, setConfirming] = useState(false);
  const canAct = !offline && !outside.ended;
  const working = transcript?.activeTurn !== null;
  const reset = transcript?.items.at(-1);
  const justReset = reset?.kind === "system_notice" && reset.code === "context_reset";
  return (
    <>
      <BotHomeCardBar onBack={onBack}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>
          <bdi className="truncate">{outside.title}</bdi>
        </h2>
      </BotHomeCardBar>
      {loading ? (
        <Skeleton className="mx-4 h-4" />
      ) : !transcript ? (
        <div
          role="status"
          className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center"
        >
          This conversation did not load
          {!offline && (
            <button type="button" className={BOT_SETTINGS_PILL_ACTION_CLASS} onClick={retry}>
              Try again
            </button>
          )}
        </div>
      ) : (
        <section
          aria-label={`Conversation in ${outside.sourceLabel}`}
          className="flex min-h-0 flex-col"
        >
          <OutsideMessages bot={bot} transcript={transcript} sourceLabel={outside.sourceLabel} />
          <footer className="mx-2 mb-2 flex items-center gap-3 rounded-card bg-fill-faint py-2.5 pr-2.5 pl-3.5 text-body text-fg-muted">
            <div className="min-w-0 flex-1 wrap-anywhere">
              {offline ? (
                <>
                  <p className="m-0 font-semibold text-fg">Computer offline</p>
                  These are the last messages on this device. Newer ones show when the computer is
                  back.
                </>
              ) : outside.ended ? (
                <>
                  <p className="m-0 font-semibold text-fg">This conversation has ended</p>
                  {bot.name} no longer answers here. You can still read it.
                </>
              ) : notStopped ? (
                <>
                  <p className="m-0 font-semibold text-fg">{bot.name} was not stopped</p>
                  Check the connection and try again.
                </>
              ) : (
                <>
                  To say something, write in <bdi>{outside.sourceLabel}</bdi>.
                </>
              )}
            </div>
            {canAct && working && (
              <button
                type="button"
                className={BOT_SETTINGS_PILL_ACTION_CLASS}
                aria-label={`Stop ${bot.name}`}
                disabled={stopping}
                onClick={stop}
              >
                Stop
              </button>
            )}
            {canAct && !working && !justReset && (
              <button
                type="button"
                className={BOT_SETTINGS_PILL_ACTION_CLASS}
                aria-label="Start fresh in this conversation"
                onClick={() => {
                  freshStart.reset();
                  setConfirming(true);
                }}
              >
                Start fresh…
              </button>
            )}
          </footer>
          {confirming && canAct && (
            <BotFreshStartDialog
              botName={bot.name}
              outside
              freshStart={freshStart}
              onClose={() => setConfirming(false)}
              onDone={() => setConfirming(false)}
            />
          )}
        </section>
      )}
    </>
  );
}

export function OutsideMessages({
  bot,
  transcript,
  sourceLabel,
}: {
  readonly bot: Pick<BotSummary, "name" | "avatar">;
  readonly transcript: OutsideTranscript;
  readonly sourceLabel: string;
}) {
  const { scrollRef, contentRef } = useStickToBottom({ initial: "instant", resize: "instant" });
  const now = useNow();
  return (
    <div ref={scrollRef} className="min-h-0 overflow-y-auto">
      <div ref={contentRef}>
        <p className="m-0 pr-4 pl-11 text-label wrap-anywhere text-fg-subtle">
          <bdi>{sourceLabel}</bdi>
        </p>
        <ol className="m-0 flex list-none flex-col gap-4.5 px-4 pt-3.5 pb-4">
          {outsideMessages(transcript, bot.name).map((message) => {
            if (message.kind === "notice") {
              return (
                <li
                  key={message.id}
                  role="status"
                  className="text-center text-label text-fg-subtle"
                >
                  {message.text}
                </li>
              );
            }
            return (
              <li key={message.id} className="flex items-start gap-2.5">
                {message.bot ? (
                  <BotAvatar {...bot.avatar} size="xs" className="size-4.5" />
                ) : (
                  <span className="grid size-4.5 flex-none place-items-center overflow-hidden rounded-capsule bg-fill-regular text-caption font-semibold text-fg-muted">
                    {Array.from(message.speaker)[0]?.toUpperCase()}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="m-0 flex items-baseline gap-2 text-body font-semibold wrap-anywhere">
                    <bdi>{message.speaker}</bdi>
                    {!message.working && (
                      <time className="flex-none text-label font-normal text-fg-subtle">
                        {formatBotRelativeTime(message.createdAt, now)}
                      </time>
                    )}
                  </p>
                  {message.activity.map((line) => (
                    <p
                      key={line}
                      dir="auto"
                      className="mt-0.5 mb-0 text-body wrap-anywhere text-fg-muted"
                    >
                      {line}
                    </p>
                  ))}
                  {message.text && (
                    <p
                      dir="auto"
                      className="mt-0.25 mb-0 text-body-lg leading-6 wrap-anywhere whitespace-pre-wrap"
                    >
                      {message.text}
                    </p>
                  )}
                  {message.working && (
                    <p role="status" className="mt-0.5 mb-0 text-body text-fg-muted">
                      {message.working} {Math.max(0, Math.floor((now - message.createdAt) / 1000))}s
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
