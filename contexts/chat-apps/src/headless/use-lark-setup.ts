import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { ChatAccount, LarkAccount } from "../contract.ts";
import type { BotChatAccounts } from "./index.ts";
import type { LarkConnectProblem } from "./lark-setup.ts";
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

/** Connected, not paired, and so with a setup to read. */
export function isInLarkSetup(account: ChatAccount): account is LarkAccount {
  return (
    account.app === "lark" &&
    (account.status === "setup_unfinished" ||
      account.status === "waiting_for_approval" ||
      account.status === "not_paired")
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
        `Another Bot on ${computerName} uses this app already. Make a new app for ${botName}.`,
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
