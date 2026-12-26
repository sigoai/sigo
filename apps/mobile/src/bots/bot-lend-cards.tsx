// The terminals a Bot offers to look after, and the Tasks of those it was lent (board BotLendCard, decision 0209).
import { withChecklist, type BotSummary, type LocalTask } from "@sigo/bots/contract";
import { useLendCards } from "@sigo/bots/headless";
import { useStore } from "@sigo/state/react";
import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import { randomUUID } from "expo-crypto";
import { use } from "react";
import { View } from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import { folderName } from "../inbox/inbox-view.ts";
import { LendingContext } from "../lending/lending-context.ts";
import { LendTerminal } from "../lending/lending-host.tsx";
import {
  LendProposalCard,
  LendTaskCard,
  Sheet,
  STATUS_LABEL,
  useConfirmDestructive,
  useSheetWith,
} from "../ui/index.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";

/** The person chose the Task already, so only the terminal itself can be the next step. */
const WITHOUT_STEPS = ["updateSigo", "newBot", "newTerminal", "takeBack"] as const;

export interface BotLendCardsProps {
  readonly service: URL;
  readonly bot: BotSummary;
  readonly computer: string;
  /** False while the computer cannot be reached. */
  readonly live: boolean;
  readonly now: number;
  readonly onNotice: (notice: string | null) => void;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
}

export function BotLendCards({
  service,
  bot,
  computer,
  live,
  now,
  onNotice,
  onOpenTerminal,
}: BotLendCardsProps) {
  const { environmentId } = bot;
  const target = mobileBotTarget(service, environmentId);
  const inboxes = useStore(accountInboxesStore, (shown) => shown);
  const confirm = useConfirmDestructive();
  const lending = use(LendingContext);
  const again = useSheetWith<LocalTask>();
  const lend = useLendCards(
    target,
    bot.id,
    {
      now,
      botName: bot.name,
      computer,
      live,
      offline: !live,
      deviceLabel: mobileDeviceLabel().name,
    },
    randomUUID,
    ({ terminal }) => {
      const entry = inboxes
        .find((inbox) => inbox.computer.id === environmentId)
        ?.inbox?.entries.find((shown) =>
          sameTerminalReference(shown.reference, { environmentId, ...terminal }),
        );
      return entry && { space: folderName(entry.cwd), state: STATUS_LABEL[entry.group] };
    },
  );
  const notConfirmed = (what: string) => () =>
    onNotice(`${computer} did not confirm it. Check the connection and ${what} again.`);
  const open = ({ lent }: LocalTask) => {
    if (lent) onOpenTerminal({ environmentId, ...lent.terminal }, lent.terminalTitle);
  };
  const lendingAgain = again.subject?.lent;

  return (
    <>
      {lend.cards.length > 0 && (
        <View className="gap-3 pt-3">
          {lend.cards.map((card) =>
            card.kind === "proposal" ? (
              <LendProposalCard
                key={card.key}
                view={card.view}
                onLend={(terminal) => lend.lend(card.proposal, terminal)}
                onDismiss={() => lend.dismiss(card.proposal)}
                onNewTerminal={() => lending?.newTerminal()}
              />
            ) : (
              <LendTaskCard
                key={card.key}
                view={card.view}
                onSave={({ about, checks, title, version }) =>
                  lend.save(card.task, version, {
                    title,
                    description: withChecklist(about, checks),
                  })
                }
                onTakeBack={() => {
                  onNotice(null);
                  lend.takeBack(card.task, notConfirmed("take back"));
                }}
                onOpenTerminal={() => open(card.task)}
                onLendAgain={() => void again.present(card.task)}
                onCancelTask={() =>
                  confirm({
                    title: "Cancel this Task?",
                    message: `${bot.name} stops working on it. The terminal and its agent stay as they are.`,
                    confirmLabel: "Cancel Task",
                    cancelLabel: "Keep Task",
                    onConfirm: () => {
                      onNotice(null);
                      lend.cancel(card.task, notConfirmed("cancel"));
                    },
                  })
                }
              />
            ),
          )}
        </View>
      )}
      <Sheet controller={again.controller} testID="lend-again-sheet">
        {again.subject && lendingAgain && (
          <LendTerminal
            target={target}
            terminal={{
              reference: { environmentId, ...lendingAgain.terminal },
              title: lendingAgain.terminalTitle || "this terminal",
            }}
            taskId={again.subject.id}
            withoutSteps={WITHOUT_STEPS}
            onLent={again.controller.cancel}
            onStep={() => {
              again.controller.cancel();
              if (again.subject) open(again.subject);
            }}
          />
        )}
      </Sheet>
    </>
  );
}
