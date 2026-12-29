import { useEffect, useState } from "react";

import type { PairingLink, TelegramAccount } from "../contract.ts";
import type { BotChatAccounts } from "./index.ts";
import { tokenProblem } from "./telegram-token.ts";
import type { Steps } from "./use-steps.ts";

export interface TelegramFlow {
  readonly token: string;
  readonly expired: boolean;
  /** The link was opened, and nobody has pressed Start yet. */
  readonly waiting: boolean;
  readonly editToken: (value: string) => void;
  readonly checkToken: () => Promise<void> | undefined;
  readonly pair: (account: TelegramAccount) => Promise<void>;
  readonly waitForStart: () => void;
  readonly activateHere: (account: TelegramAccount) => Promise<void>;
  readonly clear: () => void;
}

function useExpiry(link: PairingLink | undefined): [boolean, (expired: boolean) => void] {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, link.expiresAtMs - Date.now()));
    return () => clearTimeout(timer);
  }, [link]);
  return [expired, setExpired];
}

/** From the token to the first `Start`. The token and the one-time link live only in this flow. */
export function useTelegramFlow(
  api: Pick<BotChatAccounts, "connect" | "pairingLink" | "activateHere">,
  { step, show, setProblem, attempt }: Steps,
  close: () => void,
): TelegramFlow {
  const [token, setToken] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [expired, setExpired] = useExpiry(step?.name === "pair" ? step.link : undefined);

  async function openPairing(account: TelegramAccount) {
    try {
      const link = await api.pairingLink(account.id);
      setExpired(link.expiresAtMs <= Date.now());
      setWaiting(false);
      show({ name: "pair", account, link });
    } catch {
      setProblem("Could not get a pairing link. Check the connection and try again.");
    }
  }

  return {
    token,
    expired,
    waiting,
    editToken: (value) => {
      setProblem(undefined);
      setToken(value);
    },
    checkToken: () =>
      token.trim()
        ? attempt(
            async () => {
              const saved = await api.connect({ app: "telegram", token: token.trim() });
              close();
              if (saved.app === "telegram" && saved.status === "not_paired")
                await openPairing(saved);
            },
            (error) => setProblem(tokenProblem(error)),
          )
        : undefined,
    pair: (account) =>
      attempt(
        () => openPairing(account),
        () => undefined,
      ),
    waitForStart: () => setWaiting(true),
    activateHere: (account) =>
      attempt(
        async () => {
          await api.activateHere(account.id);
          close();
        },
        () => setProblem("Could not use Telegram here. Check the connection and try again."),
      ),
    clear: () => setToken(""),
  };
}
