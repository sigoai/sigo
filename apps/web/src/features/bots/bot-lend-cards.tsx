import { cancelTaskQuestion, type BotSummary, type LocalTask } from "@sigo/bots/contract";
import { useLendCards } from "@sigo/bots/headless";
import { sameTerminalReference } from "@sigo/terminals/contract";
import { useNavigate } from "@tanstack/react-router";
import { use, useState } from "react";

import {
  confirm,
  LendTaskCard,
  LentLine,
  statusLabel,
  toast,
  type LendProposalCardProps,
} from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { computerLink } from "../environment/computer-links.ts";
import { browserDeviceLabel } from "../environment/device-label.ts";
import { useOpenTerminalPane } from "../environment/use-open-terminal-pane.ts";
import { AccountInboxContext } from "../inbox/account-inbox.ts";
import { entryFolder } from "../inbox/inbox-view.ts";
import { LendTerminalDialog } from "../lending/lend-terminal-dialog.tsx";
import type { BotLocalTasks } from "./bots-api.ts";

const newOperationId = () => `web_${crypto.randomUUID()}`;

/** The terminals a Bot offers to look after, and the Tasks of those it was lent. */
export function useBotLend(
  { target, place: { environmentId, computer, live } }: Pick<BotLocalTasks, "target" | "place">,
  bot: Pick<BotSummary, "id" | "name">,
) {
  const now = useNow();
  const navigate = useNavigate();
  const inboxes = use(AccountInboxContext)?.inboxes;
  const { open, ...lend } = useLendCards(
    target,
    bot.id,
    {
      now,
      botName: bot.name,
      computer,
      offline: !live,
      live,
      deviceLabel: browserDeviceLabel().name,
    },
    newOperationId,
    ({ terminal }) => {
      const entry = inboxes
        ?.find((inbox) => inbox.computer.id === environmentId)
        ?.inbox?.entries.find((shown) =>
          sameTerminalReference(shown.reference, { environmentId, ...terminal }),
        );
      return entry && { space: entryFolder(entry), state: statusLabel(entry.group) };
    },
  );
  const notConfirmed = (what: string) => () =>
    toast.error(`${computer} did not confirm it. Check the connection and ${what} again.`);
  /** It asks which terminal to lend, so it stands at the bottom of the conversation. */
  const proposal: LendProposalCardProps | undefined = open && {
    view: open.view,
    onLend: (terminal) => lend.lend(open.proposal, terminal),
    onDismiss: () => lend.dismiss(open.proposal, notConfirmed("dismiss")),
    onNewTerminal: () => void navigate(computerLink(environmentId)),
  };
  return { ...lend, notConfirmed, proposal };
}

export type BotLend = ReturnType<typeof useBotLend>;

/** What stands in the text: which terminal was lent, and its Task. */
export function BotLendCards({
  target,
  place: { environmentId, computer, live },
  lend,
  botName,
}: Pick<BotLocalTasks, "target" | "place"> & {
  readonly lend: BotLend;
  readonly botName: string;
}) {
  const openTerminal = useOpenTerminalPane();
  const [again, setAgain] = useState<LocalTask>();
  const { notConfirmed } = lend;

  async function cancel(task: LocalTask) {
    const { confirm: confirmText, keep, text, title } = cancelTaskQuestion(task, botName);
    const sure = await confirm({ title, description: text, confirmText, cancelText: keep });
    if (sure) lend.cancel(task, { onError: notConfirmed("cancel") });
  }

  return (
    <>
      {lend.cards.map((card) => {
        if (card.kind === "lent")
          return <LentLine key={card.key} title={card.view.title} note={card.view.note} />;
        const { task, view } = card;
        const terminal = task.lent?.terminal;
        return (
          <LendTaskCard
            key={card.key}
            view={view}
            onSave={(words) => lend.save(task, words)}
            onTakeBack={() => lend.takeBack(task, notConfirmed("take back"))}
            onOpenTerminal={() => {
              if (terminal) openTerminal({ environmentId, ...terminal });
            }}
            onLendAgain={() => setAgain(task)}
            onCancelTask={() => void cancel(task)}
          />
        );
      })}
      {again?.lent && (
        <LendTerminalDialog
          key={again.id}
          target={target}
          terminal={{
            reference: { environmentId, ...again.lent.terminal },
            title: again.lent.terminalTitle || "this terminal",
          }}
          computer={computer}
          offline={!live}
          taskId={again.id}
          // The conversation is where the loan shows, so nothing else has to be said.
          onLent={() => undefined}
          withoutSteps={["updateSigo", "newBot", "newTerminal", "takeBack"]}
          onClose={() => setAgain(undefined)}
          onStep={() => {
            const terminal = again.lent?.terminal;
            setAgain(undefined);
            if (terminal) openTerminal({ environmentId, ...terminal });
          }}
        />
      )}
    </>
  );
}
