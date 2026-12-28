import type { ChatAccount } from "../contract.ts";
import type { AnyStep } from "./dialogs.ts";
import { groupRows } from "./group-rows.ts";
import { isInLarkSetup } from "./use-lark-setup.ts";
import type { Notice } from "./use-steps.ts";

/** What the page knows when it looks whether a step is over. */
interface Seen {
  readonly botName: string;
  /** The account of the step as it is now. */
  readonly current: ChatAccount | undefined;
  /** The accounts were read at least once. */
  readonly read: boolean;
  /** They are up to date, and nothing is being written. */
  readonly settled: boolean;
}

/**
 * Whether a step ended without a press on it, because its account or its group is no longer what it
 * was. The notice says what happened, where the row of the account does not.
 */
export function endOf(
  step: AnyStep | undefined,
  { botName, current, read, settled }: Seen,
): { readonly notice?: Notice } | undefined {
  switch (step?.name) {
    case "pair":
      if (!current || current.status === "not_paired") return undefined;
      if (current.status !== "connected") return {};
      return {
        notice: { account: current.id, text: `Paired. Send ${botName} a message in Telegram.` },
      };
    case "larkFinish":
    case "larkPair":
      if (current?.status === "connected")
        return {
          notice: {
            account: current.id,
            text: `Paired. Send ${botName} a message in Lark. To use it in a group, add it there.`,
          },
        };
      // The row of the account says what is wrong now, and what to do about it.
      return read && !(current && (isInLarkSetup(current) || current.status === "connecting"))
        ? {}
        : undefined;
    case "group":
    case "removeGroup": {
      if (!settled) return undefined;
      const group = groupRows(current ? current.groups : []).find(({ id }) => id === step.group.id);
      if (group && group.label === step.group.label && group.access === step.group.access)
        return undefined;
      return {
        notice: {
          account: step.account.id,
          text: group
            ? "Group settings changed. Check the current access."
            : "This group is no longer allowed.",
        },
      };
    }
    default:
      return undefined;
  }
}
