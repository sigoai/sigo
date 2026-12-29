import { BOT_IDEAS, type BotSummary } from "@sigo/bots/contract";
import type { ReactNode } from "react";

import { BotAvatar, BotIdeas, thinScrollPointer } from "../../ui/index.ts";

type FirstPageBot = Pick<BotSummary, "name" | "avatar">;

/** A conversation that nobody wrote in yet: who it is with, one question, and what to know before the first words. */
function FirstPage({
  slot,
  bot,
  title,
  children,
}: {
  readonly slot: string;
  readonly bot: FirstPageBot;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot={slot}
      {...thinScrollPointer}
      className="chat-scroll thin-scroll flex min-h-0 flex-1 flex-col items-center overflow-auto px-5 py-6 text-center"
    >
      <div className="my-auto flex w-full max-w-110 flex-col items-center">
        <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} className="size-13" />
        <h2 className="m-0 mt-4.5 text-headline font-semibold text-balance text-fg">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/**
 * A Bot that nobody wrote to yet asks one thing (DeskBotNew board, `step=firstMessage`, decision 0225). A press writes
 * the words in the message field, where they can still be changed.
 */
export function BotFirstPage({
  bot,
  onPick,
}: {
  readonly bot: FirstPageBot;
  readonly onPick: (idea: string) => void;
}) {
  return (
    <FirstPage slot="bot-first-page" bot={bot} title={`What should ${bot.name} do?`}>
      <p className="m-0 mt-1 mb-6 text-body-xl text-pretty text-fg-muted">
        It works on its own and asks you when it needs a decision.
      </p>
      <BotIdeas ideas={BOT_IDEAS} onPick={onPick} />
    </FirstPage>
  );
}

/**
 * `New conversation` before its first message (DeskBotChat board, `state=new`, decision 0238). Nothing is stored until
 * the message is sent, so leaving this page leaves nothing behind.
 */
export function BotNewConversationPage({ bot }: { readonly bot: FirstPageBot }) {
  return (
    <FirstPage slot="bot-new-conversation" bot={bot} title="What is this one about?">
      <p className="m-0 mt-1 text-body-xl text-pretty text-fg-muted">
        {bot.name} keeps it apart from your other conversations. It still knows its rules and what
        it remembers.
      </p>
    </FirstPage>
  );
}
