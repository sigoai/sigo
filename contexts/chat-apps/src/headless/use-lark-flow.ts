import type { ChatAccount, LarkAccount } from "../contract.ts";
import type { BotChatAccounts } from "./index.ts";
import { larkSetupView, type LarkSetupView } from "./lark-setup.ts";
import {
  isInLarkSetup,
  lacksLarkPermission,
  useLarkCredential,
  useLarkPairing,
  useLarkSetupCheck,
  type LarkCredentialForm,
} from "./use-lark-setup.ts";
import type { Steps } from "./use-steps.ts";

export interface LarkFlow {
  readonly form: LarkCredentialForm;
  /** Connects the app of the form, or `known` with a new App Secret. */
  readonly connect: (known?: LarkAccount) => Promise<void>;
  /** The setup as the owner sees it at `step`, in place of a dialog. */
  readonly setup: (
    step: Steps["step"],
    current: ChatAccount | undefined,
  ) => LarkSetupView | undefined;
}

export interface Place {
  readonly botName: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly onTryAgain: () => void;
}

export function useLarkFlow(
  api: BotChatAccounts,
  accounts: readonly ChatAccount[],
  { step: asked, busy, show, start, attempt }: Steps,
  place: Place,
  close: () => void,
): LarkFlow {
  const { botName, computerName, offline, onTryAgain } = place;
  const form = useLarkCredential(api, place);
  const pairing = useLarkPairing(
    api,
    asked?.name === "larkPair" ? asked.account.id : undefined,
    offline,
  );
  const toCheck = accounts.find(isInLarkSetup) ?? accounts.find(lacksLarkPermission);
  useLarkSetupCheck(api, offline ? undefined : toCheck?.id, asked?.name === "larkFinish");

  const connect = (known?: LarkAccount) =>
    attempt(
      async () => {
        const saved = await form.submit(known);
        if (!saved) return;
        close();
        if (!known && isInLarkSetup(saved)) show({ name: "larkFinish", account: saved });
      },
      () => undefined,
    );

  return {
    form,
    connect,
    setup: (step, current) => {
      if (step?.name !== "larkConnect" && step?.name !== "larkFinish" && step?.name !== "larkPair")
        return undefined;
      // Without the computer the later steps have nothing to show, and the first keeps its values.
      if (offline && step.name !== "larkConnect") return undefined;
      const latest =
        step.name !== "larkConnect" && current?.app === "lark"
          ? { ...step, account: current }
          : step;
      return larkSetupView(
        latest,
        { ...form, botName, computerName, offline, busy, pairing },
        {
          editAppId: form.editAppId,
          editAppSecret: form.editAppSecret,
          connect: () => void connect(),
          tryAgain: onTryAgain,
          go: start,
          close,
        },
      );
    },
  };
}
