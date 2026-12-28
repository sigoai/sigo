import { BOT_IDEAS, type BotSummary } from "@sigo/bots/contract";

import { BotAvatar, BotIdeas, thinScrollPointer } from "../../ui/index.ts";

/**
 * A Bot that nobody wrote to yet asks one thing (DeskBotNew board, `step=firstMessage`, decision 0220). A press writes
 * the words in the message field, where they can still be changed.
 */
export function BotFirstPage({
  bot,
  onPick,
}: {
  readonly bot: Pick<BotSummary, "name" | "avatar">;
  readonly onPick: (idea: string) => void;
}) {
  return (
    <div
      data-slot="bot-first-page"
      {...thinScrollPointer}
      className="chat-scroll thin-scroll flex min-h-0 flex-1 flex-col items-center overflow-auto px-5 py-6 text-center"
    >
      <div className="my-auto flex w-full max-w-110 flex-col items-center">
        <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} className="size-13" />
        <h2 className="m-0 mt-4.5 text-headline font-semibold text-balance text-fg">
          What should {bot.name} do?
        </h2>
        <p className="m-0 mt-1 mb-6 text-body-xl text-pretty text-fg-muted">
          It works on its own and asks you when it needs a decision.
        </p>
        <BotIdeas ideas={BOT_IDEAS} onPick={onPick} />
      </div>
    </div>
  );
}
