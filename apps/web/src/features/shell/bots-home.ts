import type { BotSummary } from "@sigo/bots/contract";
import type { BotListStatus } from "@sigo/bots/headless";

import type { WaitingThing } from "../inbox/waiting.ts";

// Home is Bots (decision 0227): the Bot that has waited longest for the person, else the one that was open last.

interface BotPlace {
  readonly environmentId: string;
  readonly botId: string;
}

interface Computer {
  readonly id: string;
  readonly name: string;
}

export interface BotsHomeSources {
  /** The computers that this build offers; undefined until the account has said. */
  readonly computers: readonly Computer[] | undefined;
  readonly computersFailed: boolean;
  /** Computers that this browser may open without asking them for approval. */
  readonly readable: readonly string[];
  /** Every readable computer has said which of its Bots wait, or will not. */
  readonly settled: boolean;
  /** The one list, the longest wait first. */
  readonly waiting: readonly WaitingThing[];
  /** The Bot that was open last. */
  readonly left: BotPlace | undefined;
  /** As they are listed. */
  readonly bots: readonly BotSummary[];
  readonly firstBot: { readonly environmentId: string } | undefined;
  /** Computers that are there while their Bots are not. */
  readonly unavailable: readonly { readonly environmentId: string }[];
  readonly status: BotListStatus;
  readonly isHidden: (bot: BotSummary) => boolean;
}

export type BotsHome =
  /** Without a `botId`: the Bot that the first message makes there. */
  | {
      readonly kind: "open";
      readonly environmentId: string;
      readonly botId: string | undefined;
    }
  | { readonly kind: "loading" | "failed" | "noComputer" }
  /** No computer has let this browser in. The computer is there while it is the only one. */
  | { readonly kind: "locked"; readonly computer: Computer | undefined }
  /** The computers are out of reach and left nothing to read. */
  | { readonly kind: "away" };

const open = (environmentId: string, botId?: string): BotsHome => ({
  kind: "open",
  environmentId,
  botId,
});

export function chooseBotsHome(sources: BotsHomeSources): BotsHome {
  const { computers, waiting, left, firstBot, status } = sources;
  if (!computers) return { kind: sources.computersFailed ? "failed" : "loading" };
  if (computers.length === 0) return { kind: "noComputer" };
  const readable = sources.readable.filter((id) =>
    computers.some((computer) => computer.id === id),
  );

  for (const thing of waiting)
    if (
      (thing.kind === "bot_question" || thing.kind === "bot_review") &&
      thing.ask.botId &&
      readable.includes(thing.ask.environmentId)
    )
      return open(thing.ask.environmentId, thing.ask.botId);
  if (!sources.settled) return { kind: "loading" };

  const bots = sources.bots.filter(({ environmentId }) => readable.includes(environmentId));
  const bot =
    bots.find(
      ({ id, environmentId }) => id === left?.botId && environmentId === left.environmentId,
    ) ??
    bots.find((it) => !sources.isHidden(it)) ??
    bots[0];
  if (bot) return open(bot.environmentId, bot.id);
  if (readable.length === 0)
    return { kind: "locked", computer: computers.length === 1 ? computers[0] : undefined };
  if (status === "loading") return { kind: status };
  // The page of such a computer says what is wrong with its Bots, and what to do.
  const next = [firstBot, ...sources.unavailable].find(
    (each) => each && readable.includes(each.environmentId),
  );
  if (next) return open(next.environmentId);
  if (status === "failed") return { kind: status };
  return { kind: "away" };
}
