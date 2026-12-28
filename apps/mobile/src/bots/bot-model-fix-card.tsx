import type { BotModelReadiness } from "@sigo/bots/contract";
import type { CliSubscriptionKind } from "@sigo/model-access/contract";
import { botComputerName, readinessFixCopy } from "@sigo/model-access/headless";

import { openLink } from "../platform/open-link.ts";
import { ChatNote } from "../ui/patterns/chat-thread/ChatNote.tsx";

/**
 * What the Bot needs before it can answer (ModelNeededCard board, decisions 0122 and 0225), in the card at the bottom.
 * `Sign in` opens a terminal on the Bot's computer that runs the agent's own login command.
 */
export function BotModelFixCard({
  botName,
  runtime,
  readiness,
  onOpenModelSettings,
  onSignIn,
  signingIn,
}: {
  readonly botName: string;
  readonly runtime: "local" | "cloud";
  readonly readiness: BotModelReadiness;
  readonly onOpenModelSettings: () => void;
  readonly onSignIn: (codingPlan: CliSubscriptionKind) => void;
  /** A sign-in terminal is being opened; a second tap would open another. */
  readonly signingIn: boolean;
}) {
  const copy = readinessFixCopy(readiness, { botName, computerName: botComputerName(runtime) });
  if (!copy) return null;
  const { fix } = readiness;
  return (
    <ChatNote
      testID="bot-chat-model-fix"
      title={copy.title}
      text={copy.body}
      buttons={copy.actions.map(({ href, kind, label, primary }) => ({
        label,
        primary,
        testID: `bot-chat-model-fix-${kind}`,
        disabled: kind === "sign_in" && signingIn,
        onPress() {
          if (kind === "install_guide" && fix?.kind === "install") void openLink(fix.guideUrl);
          else if (kind === "sign_in" && fix?.kind === "sign_in") onSignIn(fix.codingPlan);
          else if (kind === "add_credit" && href) void openLink(href);
          else onOpenModelSettings();
        },
      }))}
    />
  );
}
