// The terminals a Bot offers to look after, and the Tasks of those it was lent (board BotLendCard, decision 0209).
import { cancelTaskQuestion, type BotSummary, type LocalTask } from "@sigo/bots/contract";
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
  LendTaskCard,
  LentLine,
  Sheet,
  STATUS_LABEL,
  useConfirmDestructive,
  useSheetWith,
  type LendProposalCardProps,
} from "../ui/index.ts";
import { mobileBotTarget } from "./mobile-bot-target.ts";

/** The person chose the Task already, so only the terminal itself can be the next step. */
const WITHOUT_STEPS = ["updateSigo", "newBot", "newTerminal", "takeBack"] as const;

interface BotLendInput {
  readonly service: URL;
  readonly environmentId: string;
  readonly bot: Pick<BotSummary, "id" | "name">;
  readonly computer: string;
  /** False while the computer cannot be reached. */
  readonly live: boolean;
  readonly now: number;
  readonly onNotice: (notice: string | null) => void;
}

/** The terminals a Bot offers to look after, and the Tasks of those it was lent. */
export function useBotLend({
  service,
  environmentId,
  bot,
  computer,
  live,
  now,
  onNotice,
}: BotLendInput) {
  const inboxes = useStore(accountInboxesStore, (shown) => shown);
  const lending = use(LendingContext);
  const target = mobileBotTarget(service, environmentId);
  const { open, ...lend } = useLendCards(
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
  /** It asks which terminal to lend, so it stands at the bottom of the conversation. */
  const proposal: LendProposalCardProps | undefined = open && {
    view: open.view,
    onLend: (terminal) => lend.lend(open.proposal, terminal),
    onDismiss: () => lend.dismiss(open.proposal, notConfirmed("dismiss")),
    onNewTerminal: () => lending?.newTerminal(),
  };
  return { ...lend, target, environmentId, botName: bot.name, onNotice, notConfirmed, proposal };
}

/** What stands in the text: which terminal was lent, and its Task. */
export function BotLendCards({
  lend,
  onOpenTerminal,
}: {
  readonly lend: ReturnType<typeof useBotLend>;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
}) {
  const { target, environmentId, botName, onNotice, notConfirmed } = lend;
  const confirm = useConfirmDestructive();
  const again = useSheetWith<LocalTask>();
  const open = ({ lent }: LocalTask) => {
    if (lent) onOpenTerminal({ environmentId, ...lent.terminal }, lent.terminalTitle);
  };
  const lendingAgain = again.subject?.lent;

  return (
    <>
      {lend.cards.length > 0 && (
        <View className="gap-[20px] pt-[20px]">
          {lend.cards.map((card) =>
            card.kind === "lent" ? (
              <LentLine key={card.key} title={card.view.title} note={card.view.note} />
            ) : (
              <LendTaskCard
                key={card.key}
                view={card.view}
                onSave={(words) => lend.save(card.task, words)}
                onTakeBack={() => {
                  onNotice(null);
                  lend.takeBack(card.task, notConfirmed("take back"));
                }}
                onOpenTerminal={() => open(card.task)}
                onLendAgain={() => void again.present(card.task)}
                onCancelTask={() => {
                  const question = cancelTaskQuestion(card.task, botName);
                  confirm({
                    title: question.title,
                    message: question.text,
                    confirmLabel: question.confirm,
                    cancelLabel: question.keep,
                    onConfirm: () => {
                      onNotice(null);
                      lend.cancel(card.task, { onError: notConfirmed("cancel") });
                    },
                  });
                }}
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
