import type { BotConversationStore } from "@sigo/bots/client";
import {
  formatBotRelativeTime,
  type BotConversationTranscript,
  type BotSummary,
  type OutsideConversation,
} from "@sigo/bots/contract";
import {
  useOutsideConversation,
  useOutsideList,
  type BotActionTarget,
  type OutsideWindow,
} from "@sigo/bots/headless";
import { useState } from "react";

import { Skeleton, StatusDot } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";
import { BOT_HOME_BAR_TITLE_CLASS, BotHomeCardBar, BotHomePage } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES, type BotHomeView } from "./bot-home-view.ts";
import type { AttachmentReach } from "./bot-message-attachments.tsx";
import { OutsideMessages } from "./bot-outside-messages.tsx";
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
  conversation,
  initial,
  offline,
  computerName,
  saved,
  id,
  onOpen,
}: {
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  /** The conversation state of the Bot's page. The conversation that opens shows through it. */
  readonly conversation: BotConversationStore;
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
        conversation={conversation}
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
  conversation,
  outside,
  offline,
  computerName,
  saved,
  onBack,
}: {
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  readonly conversation: BotConversationStore;
  readonly outside: OutsideConversation;
  readonly offline: boolean;
  readonly computerName: string;
  readonly saved: OutsideWindow | undefined;
  readonly onBack: () => void;
}) {
  const { transcript, loading, retry, stopping, stop, freshStart, notStopped } =
    useOutsideConversation(target, bot.id, conversation, outside, offline, saved);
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
          place="outside"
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
  readonly transcript: BotConversationTranscript;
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
