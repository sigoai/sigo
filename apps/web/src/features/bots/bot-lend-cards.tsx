import { withChecklist, type BotSummary, type LocalTask } from "@sigo/bots/contract";
import { useLendCards, type BotActionTarget } from "@sigo/bots/headless";
import { sameTerminalReference } from "@sigo/terminals/contract";
import { useNavigate } from "@tanstack/react-router";
import { use, useState } from "react";

import { confirm, LendProposalCard, LendTaskCard, statusLabel, toast } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { computerLink } from "../environment/computer-links.ts";
import { browserDeviceLabel } from "../environment/device-label.ts";
import { useOpenTerminalPane } from "../environment/use-open-terminal-pane.ts";
import { AccountInboxContext } from "../inbox/account-inbox.ts";
import { entryFolder } from "../inbox/inbox-view.ts";
import { LendTerminalDialog } from "../lending/lend-terminal-dialog.tsx";

const newOperationId = () => `web_${crypto.randomUUID()}`;

/** The terminals a Bot offers to look after, and the Tasks of those it was lent. */
export function BotLendCards({
  target,
  environmentId,
  bot,
  computer,
  live,
}: {
  readonly target: BotActionTarget;
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly computer: string;
  /** False while the computer cannot be reached. */
  readonly live: boolean;
}) {
  const now = useNow();
  const navigate = useNavigate();
  const openTerminal = useOpenTerminalPane();
  const inboxes = use(AccountInboxContext)?.inboxes;
  const [again, setAgain] = useState<LocalTask>();
  const offline = !live;
  const lend = useLendCards(
    target,
    bot.id,
    {
      now,
      botName: bot.name,
      computer,
      offline,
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

  async function cancel(task: LocalTask) {
    const sure = await confirm({
      title: "Cancel this Task?",
      description: `${bot.name} stops working on “${task.title}”. The terminal and its agent stay as they are.`,
      confirmText: "Cancel Task",
      cancelText: "Keep Task",
    });
    if (sure) lend.cancel(task, notConfirmed("cancel"));
  }

  return (
    <>
      {lend.cards.map((card) => {
        if (card.kind === "proposal")
          return (
            <LendProposalCard
              key={card.key}
              view={card.view}
              onLend={(terminal) => lend.lend(card.proposal, terminal)}
              onDismiss={() => lend.dismiss(card.proposal)}
              onNewTerminal={() => void navigate(computerLink(environmentId))}
            />
          );
        const { task, view } = card;
        const terminal = task.lent?.terminal;
        return (
          <LendTaskCard
            key={card.key}
            view={view}
            onSave={({ about, checks, title, version }) =>
              lend.save(task, version, { title, description: withChecklist(about, checks) })
            }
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
          offline={offline}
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
