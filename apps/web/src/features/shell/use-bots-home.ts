import type { AccountEnvironments } from "@sigo/relay/contract";
import { createContext, use, useEffect, useState } from "react";

import { useHiddenBots } from "../bots/hidden-bots.ts";
import type { TrustedComputers } from "../environment/trusted-computers.ts";
import type { ComputerInboxes } from "../inbox/account-inbox.ts";
import type { WaitingThing } from "../inbox/waiting.ts";
import { chooseBotsHome, type BotsHome } from "./bots-home.ts";
import type { PlacePages } from "./navigation/place-pages.ts";
import type { AccountBotList } from "./sidebar/bots-list.tsx";

/** Longer than this nobody looks at an empty page to learn which Bot waits. */
const SETTLE_MS = 2_000;

export interface BotsHomeState {
  readonly home: BotsHome;
  readonly retry: () => void;
}

export const BotsHomeContext = createContext<BotsHomeState | undefined>(undefined);

export function useBotsHomeState(): BotsHomeState {
  const state = use(BotsHomeContext);
  if (!state) throw new Error("useBotsHomeState must be used inside the browser workbench.");
  return state;
}

/** Whether a computer has yet to say which of its Bots wait. */
function isAwaited(
  { computer, connected, refused, failure }: ComputerInboxes["inboxes"][number],
  { bots, asks, presenceByEnv, unavailable }: AccountBotList,
): boolean {
  if (!computer.online || refused !== undefined || failure) return false;
  if (!connected) return true;
  const { id } = computer;
  if (unavailable.some(({ environmentId }) => environmentId === id)) return false;
  if (presenceByEnv.get(id)?.offline !== false) return true;
  return bots.some(
    (bot) =>
      bot.environmentId === id &&
      bot.needsYouCount > 0 &&
      !asks.some((ask) => ask.botId === bot.id),
  );
}

/** Where Bots opens now. */
export function useBotsHome({
  computers,
  computersFailed,
  trusted,
  refused,
  inboxes,
  waiting,
  pages,
  bots,
}: {
  readonly computers: AccountEnvironments["environments"] | undefined;
  readonly computersFailed: boolean;
  readonly trusted: TrustedComputers;
  /** Computers that did not let this browser in when the shell opened them. */
  readonly refused: ReadonlySet<string>;
  readonly inboxes: ComputerInboxes["inboxes"];
  readonly waiting: readonly WaitingThing[];
  readonly pages: PlacePages;
  readonly bots: AccountBotList;
}): BotsHomeState {
  const { isHidden } = useHiddenBots();
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  const unreadable = new Set([
    ...refused,
    ...inboxes.flatMap(({ computer, refused: why }) =>
      why === "approval" || why === "revoked" ? [computer.id] : [],
    ),
  ]);
  const readable = trusted.ids.filter((id) => !unreadable.has(id));
  // A cloud computer runs, and costs, while something is connected, so nobody waits for one.
  const awaited = inboxes.filter(
    ({ computer }) =>
      readable.includes(computer.id) &&
      computers?.some(({ id, origin }) => id === computer.id && origin?.kind !== "cloud"),
  );
  const { bots: left } = pages;
  const home = chooseBotsHome({
    computers,
    computersFailed,
    readable,
    settled:
      trusted.known &&
      (late || (computers !== undefined && !awaited.some((inbox) => isAwaited(inbox, bots)))),
    waiting,
    left,
    bots: bots.bots,
    firstBot: bots.firstBot,
    unavailable: bots.unavailable,
    status: bots.status,
    isHidden,
  });
  return { home, retry: bots.retry };
}
