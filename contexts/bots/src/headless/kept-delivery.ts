import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

import type { BotActionTarget } from "./bot-actions.ts";
import { botQueryKeys, type BotCatalogRead } from "./bot-query-options.ts";
import { deliverOutgoing } from "./outgoing-delivery.ts";

const LOOK_AGAIN_MS = 10_000;

export interface KeptComputer {
  readonly target: BotActionTarget;
  /** It can be reached now, and that wakes nothing. */
  readonly online: boolean;
  /** The Bots on it that this device keeps messages for. */
  readonly bots: () => readonly string[];
}

/** The newest list of its Bots that this device has read from a computer. */
function catalogOf(cache: QueryClient, { environmentKey }: BotActionTarget) {
  const lists = cache
    .getQueriesData<BotCatalogRead>({ queryKey: botQueryKeys.list(environmentKey) })
    .flatMap(([, list]) => list ?? []);
  return lists.find(({ source }) => source === "live") ?? lists[0];
}

/**
 * The messages to a Bot that its computer no longer has go with it to the computer that has it now. They are forgotten
 * once every other computer itself said that it does not have the Bot: then it was deleted.
 */
function follow(
  cache: QueryClient,
  computers: readonly KeptComputer[],
  from: KeptComputer,
  botId: string,
): void {
  const outgoing = from.target.outgoing(botId);
  const has = ({ target }: KeptComputer) =>
    catalogOf(cache, target)?.bots.some(({ id }) => id === botId);
  const list = catalogOf(cache, from.target);
  const { messages } = outgoing.store.getState();
  const gone =
    (list?.source === "live" && !has(from)) ||
    messages.some(({ progress }) => progress.state === "not_sent" && progress.why === "bot_gone");
  if (!gone) return;
  const others = computers.filter((each) => each !== from);
  const home = others.find(has);
  if (!home && others.some(({ target }) => catalogOf(cache, target)?.source !== "live")) return;
  for (const message of messages) {
    const { progress } = message;
    const refused = progress.state === "not_sent" && progress.why === "bot_gone";
    if (progress.state !== "canceled")
      home?.target
        .outgoing(botId)
        .add(refused ? { ...message, progress: { state: "waiting" } } : message);
    outgoing.remove(message.operationId);
  }
}

/** Sends what this device keeps for every Bot whose computer can be reached, also for those that nobody looks at. */
export async function deliverKept(
  cache: QueryClient,
  computers: readonly KeptComputer[],
): Promise<void> {
  await Promise.all(
    computers
      .filter(({ online }) => online)
      .flatMap((computer) =>
        computer.bots().map(async (botId) => {
          await deliverOutgoing(cache, computer.target, botId);
          follow(cache, computers, computer, botId);
        }),
      ),
  );
}

/**
 * `deliverKept` for as long as the app is open. Only one window at a time sends the messages of a conversation.
 * `onLookAgain` calls its listener in an app whose own timers stand still while nobody sees it.
 */
export function useKeptDelivery(
  computers: readonly KeptComputer[],
  active: boolean,
  onLookAgain?: (listener: () => void) => () => void,
): void {
  const cache = useQueryClient();
  const deliver = useEffectEvent(() => void deliverKept(cache, computers));
  const reachable = computers
    .flatMap(({ target, online }) => (online ? [target.environmentKey] : []))
    .join("\n");
  useEffect(() => {
    if (!active || reachable === "") return;
    deliver();
    const timer = setInterval(() => deliver(), LOOK_AGAIN_MS);
    const stop = onLookAgain?.(() => deliver());
    return () => {
      clearInterval(timer);
      stop?.();
    };
  }, [active, reachable, onLookAgain]);
}
