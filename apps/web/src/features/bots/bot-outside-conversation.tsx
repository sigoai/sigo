import {
  formatBotRelativeTime,
  type BotSummary,
  outsideMessages,
  skippedAttachmentLines,
  type OutsideTranscript,
  type OutsideConversation,
} from "@sigo/bots/contract";
import {
  useOutsideConversation,
  useOutsideList,
  type BotActionTarget,
  type OutsideWindow,
} from "@sigo/bots/headless";
import { useState } from "react";
import { useStickToBottom } from "use-stick-to-bottom";

import { BotAvatar, Skeleton, SkippedAttachmentNotes, StatusDot } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { thinScrollPointer } from "../../ui/lib/thin-scroll.ts";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";
import { BOT_HOME_BAR_TITLE_CLASS, BotHomeCardBar, BotHomePage } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES, type BotHomeView } from "./bot-home-view.ts";
import { MessageAttachments, type AttachmentReach } from "./bot-message-attachments.tsx";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BotSettingsNote,
  BotSettingsRowText,
  BotSettingsSection,
} from "./bot-settings-section.tsx";

const EMPTY: readonly OutsideConversation[] = [];

/** What people asked the Bot in a chat app, to read along (decisions 0219 and 0225): every conversation, or one. */
export function OutsidePages({
  bot,
  target,
  initial,
  offline,
  computerName,
  saved,
  id,
  onOpen,
}: {
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  readonly initial: readonly OutsideConversation[] | undefined;
  readonly offline: boolean;
  readonly computerName: string;
  readonly saved: readonly OutsideWindow[] | undefined;
  /** The conversation that is open. One that is not known here leaves the list. */
  readonly id: string | undefined;
  readonly onOpen: (view: BotHomeView) => void;
}) {
  const conversations = useOutsideList(target, bot.id, initial ?? EMPTY, offline);
  const outside = conversations.find((conversation) => conversation.id === id);
  if (outside)
    return (
      <OutsidePage
        key={outside.id}
        bot={bot}
        target={target}
        outside={outside}
        offline={offline}
        computerName={computerName}
        saved={saved?.find((window) => window.id === outside.id)}
        onBack={() => onOpen({ page: "outsideList" })}
      />
    );
  return (
    <BotHomePage
      title={BOT_HOME_TITLES.outsideList}
      to={BOT_HOME_TITLES.knowledge}
      onBack={() => onOpen({ page: "knowledge" })}
    >
      <OutsideList
        botName={bot.name}
        conversations={conversations}
        offline={offline}
        onOpen={(opened) => onOpen({ page: "outside", id: opened })}
      />
    </BotHomePage>
  );
}

export function OutsideList({
  botName,
  conversations,
  offline,
  onOpen,
}: {
  readonly botName: string;
  readonly conversations: readonly OutsideConversation[];
  readonly offline: boolean;
  readonly onOpen: (id: string) => void;
}) {
  const now = useNow();
  return (
    <BotSettingsSection label={BOT_HOME_TITLES.outsideList} quiet>
      {offline && (
        <BotSettingsNote>
          Computer offline. These are the conversations this device has.
        </BotSettingsNote>
      )}
      {!conversations.length && (
        <BotSettingsNote>What people ask {botName} in a chat app shows up here.</BotSettingsNote>
      )}
      {conversations
        .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
        .map(({ id, title, sourceLabel, ended, lastActivityAt, working }) => (
          <button
            key={id}
            type="button"
            className={BOT_SETTINGS_ROW_BUTTON_CLASS}
            onClick={() => onOpen(id)}
          >
            <BotSettingsRowText
              title={<bdi>{title}</bdi>}
              soft={offline}
              sub={
                <span className="truncate text-fg-muted">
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
              <span className="flex-none text-body text-fg-muted">
                {formatBotRelativeTime(lastActivityAt, now)}
              </span>
            )}
          </button>
        ))}
    </BotSettingsSection>
  );
}

export function OutsidePage({
  bot,
  target,
  outside,
  offline,
  computerName,
  saved,
  onBack,
}: {
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  readonly outside: OutsideConversation;
  readonly offline: boolean;
  readonly computerName: string;
  readonly saved: OutsideWindow | undefined;
  readonly onBack: () => void;
}) {
  const { transcript, loading, retry, stopping, stop, freshStart, notStopped } =
    useOutsideConversation(target, bot.id, outside, offline, saved);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <BotHomeCardBar to={BOT_HOME_TITLES.outsideList} onBack={onBack}>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>
          <bdi className="truncate">{outside.title}</bdi>
        </h2>
      </BotHomeCardBar>
      {loading ? (
        <div
          aria-busy="true"
          aria-label="Loading the conversation"
          className="flex flex-col gap-5 px-4 pt-3"
        >
          {[92, 78, 64].map((width) => (
            <Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
          ))}
        </div>
      ) : !transcript ? (
        <div
          role="status"
          className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center"
        >
          <p className="m-0 text-body-lg font-semibold">This conversation did not load</p>
          <p className="m-0 text-body text-fg-muted">
            {offline
              ? "Connect the computer to see its messages."
              : "The computer did not reply. Try again to see the latest messages."}
          </p>
          {!offline && (
            <button type="button" className={BOT_SETTINGS_PILL_ACTION_CLASS} onClick={retry}>
              Try again
            </button>
          )}
        </div>
      ) : (
        <OutsideConversationView
          bot={bot}
          reach={{ target, online: !offline, computerName }}
          outside={outside}
          transcript={transcript}
          stopping={stopping}
          notStopped={notStopped}
          onStop={stop}
          onFresh={() => {
            freshStart.reset();
            setConfirming(true);
          }}
        />
      )}
      {confirming && !offline && !outside.ended && (
        <BotFreshStartDialog
          botName={bot.name}
          outside
          freshStart={freshStart}
          onClose={() => setConfirming(false)}
          onDone={() => setConfirming(false)}
        />
      )}
    </>
  );
}

export function OutsideConversationView({
  bot,
  reach,
  outside,
  transcript,
  stopping,
  notStopped,
  onStop,
  onFresh,
}: {
  readonly bot: Pick<BotSummary, "id" | "name" | "avatar">;
  readonly reach: AttachmentReach;
  readonly outside: OutsideConversation;
  readonly transcript: OutsideTranscript;
  readonly stopping: boolean;
  readonly notStopped: boolean;
  readonly onStop: () => void;
  readonly onFresh: () => void;
}) {
  const canAct = reach.online && !outside.ended;
  const working = transcript.activeTurn !== null;
  const reset = transcript.items.at(-1);
  const justReset = reset?.kind === "system_notice" && reset.code === "context_reset";
  return (
    <section
      aria-label={`Conversation in ${outside.sourceLabel}`}
      className="flex min-h-0 flex-col text-fg"
    >
      <OutsideMessages
        bot={bot}
        conversationId={outside.id}
        transcript={transcript}
        sourceLabel={outside.sourceLabel}
        reach={reach}
      />
      <footer className="mx-2 mb-2 flex items-center gap-3 rounded-card bg-fill-faint py-2.5 pr-2.5 pl-3.5 text-body text-fg-muted">
        <div className="min-w-0 flex-1 wrap-anywhere">
          {!reach.online ? (
            <>
              <p className="m-0 font-semibold text-fg">Computer offline</p>
              These are the last messages on this device. Newer ones show when the computer is back.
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
            onClick={onStop}
          >
            Stop
          </button>
        )}
        {canAct && !working && !justReset && (
          <button
            type="button"
            className={BOT_SETTINGS_PILL_ACTION_CLASS}
            aria-label="Start fresh in this conversation"
            onClick={onFresh}
          >
            Start fresh…
          </button>
        )}
      </footer>
    </section>
  );
}

function OutsideMessages({
  bot,
  conversationId,
  transcript,
  sourceLabel,
  reach,
}: {
  readonly bot: Pick<BotSummary, "id" | "name" | "avatar">;
  readonly conversationId: string;
  readonly reach: AttachmentReach;
  readonly transcript: OutsideTranscript;
  readonly sourceLabel: string;
}) {
  const { scrollRef, contentRef } = useStickToBottom({ initial: "instant", resize: "instant" });
  const now = useNow(true, transcript.activeTurn ? "second" : "minute");
  return (
    <div ref={scrollRef} {...thinScrollPointer} className="thin-scroll min-h-0 overflow-y-auto">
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
                  {message.attachments.length > 0 && (
                    <div className="my-1.5 flex flex-col items-start gap-1.5">
                      <MessageAttachments
                        reach={reach}
                        message={{ botId: bot.id, conversationId }}
                        attachments={message.attachments}
                        side="start"
                        botName={bot.name}
                      />
                    </div>
                  )}
                  {message.text && (
                    <p
                      dir="auto"
                      className="mt-0.25 mb-0 text-body-lg leading-6 text-pretty wrap-anywhere whitespace-pre-wrap text-fg"
                    >
                      {message.text}
                    </p>
                  )}
                  <SkippedAttachmentNotes
                    lines={skippedAttachmentLines(message.skippedAttachments, {
                      botName: bot.name,
                      computerName: reach.computerName,
                    })}
                    side="start"
                  />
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
