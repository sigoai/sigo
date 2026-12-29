import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";

import type { ChatAccount, LarkAccount, PairingCode } from "../contract.ts";
import { LARK_FILES, LARK_READ, LARK_WHOLE_GROUP } from "../lark-console.ts";
import type { BotChatAccounts } from "./index.ts";
import type { LarkConnectProblem, LarkPairingCode } from "./lark-setup.ts";
import { retry } from "./telegram-token.ts";

const WATCHED_MS = 5_000;
const UNWATCHED_MS = 30_000;

/** Keeps reading what is left to do in Lark: every few seconds while the owner looks at it. */
export function useLarkSetupCheck(
  api: Pick<BotChatAccounts, "queryKey" | "checkLarkSetup">,
  accountId: string | undefined,
  watched: boolean,
): void {
  useQuery({
    queryKey: [...api.queryKey, "lark-setup", accountId],
    enabled: accountId !== undefined,
    queryFn: async ({ signal }) => {
      if (accountId !== undefined) await api.checkLarkSetup(accountId, signal);
      return null;
    },
    refetchInterval: watched ? WATCHED_MS : UNWATCHED_MS,
  });
}

const CODE_LIFE_MS = 600_000;
const CODE_RETRY_MS = 5_000;

/** The clocks of the two computers can differ, so the time that is left has its limits. */
function codeLife({ expiresAtMs }: PairingCode): number {
  return Math.min(Math.max(expiresAtMs - Date.now(), CODE_LIFE_MS / 10), CODE_LIFE_MS);
}

const NO_CODE: LarkPairingCode = { code: undefined, failed: false };

/**
 * A code for the account as long as one is asked for, and a new one in its place when it expires.
 * A new code ends the one before, which the owner may just be pasting in Lark. So a lost connection
 * only pauses this, and the code from before still counts afterwards.
 * It is a secret, so it stays out of the query cache.
 */
export function useLarkPairing(
  api: Pick<BotChatAccounts, "pairingCode">,
  accountId: string | undefined,
  paused: boolean,
): LarkPairingCode {
  const [found, setFound] = useState<
    LarkPairingCode & { readonly accountId?: string; readonly until?: number }
  >(NO_CODE);
  const read = useEffectEvent((id: string) => api.pairingCode(id));
  const timeLeft = useEffectEvent((id: string) =>
    found.accountId === id && found.until !== undefined ? found.until - Date.now() : 0,
  );
  useEffect(() => () => setFound(NO_CODE), [accountId]);
  useEffect(() => {
    if (accountId === undefined || paused) return;
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      read(accountId).then(
        (code) => {
          if (ended) return;
          const life = codeLife(code);
          setFound({ accountId, code, failed: false, until: Date.now() + life });
          timer = setTimeout(next, life);
        },
        () => {
          if (ended) return;
          // The code from before may have been replaced, so it is not shown any longer.
          setFound({ accountId, code: undefined, failed: true });
          timer = setTimeout(next, CODE_RETRY_MS);
        },
      );
    };
    const left = timeLeft(accountId);
    if (left > 0) timer = setTimeout(next, left);
    else next();
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [accountId, paused]);
  return found.accountId === accountId ? found : NO_CODE;
}

/** Connected, not paired, and so with a setup to read. */
export function isInLarkSetup(account: ChatAccount): account is LarkAccount {
  return (
    account.app === "lark" &&
    (account.status === "setup_unfinished" ||
      account.status === "waiting_for_approval" ||
      account.status === "not_paired")
  );
}

/** In use, and still without a permission that the owner can have allowed at any time. */
export function lacksLarkPermission(account: ChatAccount): boolean {
  const missing = account.app === "lark" ? account.setup?.missingPermissions : undefined;
  return (
    account.status === "connected" &&
    [LARK_WHOLE_GROUP, LARK_FILES, LARK_READ].some((permission) => missing?.includes(permission))
  );
}

function other(text: string): LarkConnectProblem {
  return { kind: "other", text };
}

function connectProblem(
  error: unknown,
  { botName, computerName }: { readonly botName: string; readonly computerName: string },
): LarkConnectProblem {
  if (!isDaemonRpcError(error)) return other(retry);
  switch (error.status) {
    case StatusCode.INVALID_ARGUMENT:
      return { kind: "refused" };
    case StatusCode.UNAVAILABLE:
      return other(
        `${computerName} could not reach Lark. Check its connection, then connect again.`,
      );
    case StatusCode.PERMISSION_DENIED:
      return other(
        "Lark does not let this app in. Check in its console that it is turned on, then connect again.",
      );
    case StatusCode.ALREADY_EXISTS:
      return other(
        // Another client connected one while this dialog was open.
        error.domainCode === "account_mismatch"
          ? `${botName} is connected to another app already. Remove Lark first to use this one.`
          : `Another Bot on ${computerName} uses this app already. Make a new app for ${botName}.`,
      );
    default:
      return other(retry);
  }
}

export interface LarkCredentialForm {
  readonly appId: string;
  readonly appSecret: string;
  readonly problem: LarkConnectProblem | undefined;
  readonly editAppId: (value: string) => void;
  readonly editAppSecret: (value: string) => void;
  readonly clear: () => void;
  /** Connects the app of the form, or `known` with a new App Secret. `undefined` when it failed. */
  readonly submit: (known?: LarkAccount) => Promise<LarkAccount | undefined>;
}

/** The two values live only as long as the dialog, and stay when a try fails. */
export function useLarkCredential(
  api: Pick<BotChatAccounts, "connect">,
  place: { readonly botName: string; readonly computerName: string },
): LarkCredentialForm {
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [problem, setProblem] = useState<LarkConnectProblem>();
  return {
    appId,
    appSecret,
    problem,
    editAppId: (value) => {
      setProblem(undefined);
      setAppId(value);
    },
    editAppSecret: (value) => {
      setProblem(undefined);
      setAppSecret(value);
    },
    clear: () => {
      setAppId("");
      setAppSecret("");
      setProblem(undefined);
    },
    submit: async (known) => {
      setProblem(undefined);
      try {
        const account = await api.connect({
          app: "lark",
          region: known?.region ?? "lark",
          appId: known?.appId ?? appId.trim(),
          appSecret: appSecret.trim(),
        });
        return account.app === "lark" ? account : undefined;
      } catch (error) {
        setProblem(connectProblem(error, place));
        return undefined;
      }
    },
  };
}
