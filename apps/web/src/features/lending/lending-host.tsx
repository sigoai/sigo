import { useTakeBack, type LendingTarget } from "@sigo/bots/headless";
import { lentNotice, takenBackNotice } from "@sigo/commands/lending";
import { useNavigate } from "@tanstack/react-router";
import { useState, type ComponentProps, type ReactNode } from "react";

import { toast } from "../../ui/index.ts";
import { botLink } from "../bots/bot-links.ts";
import { DeviceRequestDialog } from "../devices/device-request-dialog.tsx";
import { computerLink, terminalRouteLink } from "../environment/computer-links.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { AccountInboxContext, useAccountInbox, type AccountInbox } from "../inbox/account-inbox.ts";
import { LendTerminalDialog } from "./lend-terminal-dialog.tsx";
import { LendingContext, type TerminalToLend } from "./lending-context.ts";

/** A browser cannot update Sigo on a computer; the words of the dialog say where to do it. */
const WITHOUT_STEPS = ["updateSigo"] as const;

function lendingTarget({ clientFor }: AccountInbox, environmentId: string): LendingTarget {
  const client = clientFor(environmentId);
  return {
    environmentKey: environmentKey(client.target),
    rpc: client.rpc,
    mutationSignal: (timeout) => AbortSignal.timeout(timeout),
  };
}

function computerOf({ inboxes }: AccountInbox, environmentId: string) {
  const shown = inboxes.find(({ computer }) => computer.id === environmentId);
  return {
    name: shown?.computer.name ?? "This computer",
    offline: !shown?.computer.online || !shown.connected,
  };
}

const newOperationId = () => `web_${crypto.randomUUID()}`;

/** The Inbox of the account, and lending the terminals in it, for everything in the shell. */
export function ShellInbox({
  inbox,
  ...lending
}: {
  readonly inbox: AccountInbox;
} & ComponentProps<typeof LendingHost>) {
  return (
    <AccountInboxContext value={inbox}>
      <LendingHost {...lending} />
      <DeviceRequestDialog />
    </AccountInboxContext>
  );
}

/** Lends and takes back the terminals of every computer in the browser workbench. */
function LendingHost({
  onNewBot,
  children,
}: {
  readonly onNewBot: (environmentId: string) => void;
  readonly children: ReactNode;
}) {
  const inbox = useAccountInbox();
  const navigate = useNavigate();
  const sendTakeBack = useTakeBack(newOperationId);
  const [lending, setLending] = useState<TerminalToLend>();

  function takeBack({ reference, title }: TerminalToLend, botName: string) {
    const { coreId, environmentId, terminalId } = reference;
    const { name, offline } = computerOf(inbox, environmentId);
    if (offline) {
      toast.error(`Computer offline. You can take back ${title} when ${name} is back.`);
      return;
    }
    sendTakeBack(
      lendingTarget(inbox, environmentId),
      { coreId, terminalId },
      {
        onDone: () => toast(takenBackNotice(title, botName)),
        onError: () =>
          toast.error(`${name} did not confirm it. Check the connection and take back again.`),
      },
    );
  }

  const environmentId = lending?.reference.environmentId ?? "";
  const { name, offline } = computerOf(inbox, environmentId);
  const close = () => setLending(undefined);
  return (
    <LendingContext value={{ lend: setLending, takeBack }}>
      {children}
      {lending && (
        <LendTerminalDialog
          key={JSON.stringify(lending.reference)}
          target={lendingTarget(inbox, environmentId)}
          terminal={lending}
          computer={name}
          offline={offline}
          withoutSteps={WITHOUT_STEPS}
          onClose={close}
          onLent={(bot) =>
            toast(lentNotice(lending.title, bot.name), {
              action: {
                label: "Open conversation",
                onClick: () => void navigate(botLink(environmentId, bot.botId)),
              },
            })
          }
          onStep={(step, botName) => {
            close();
            if (step === "takeBack") takeBack(lending, botName);
            else if (step === "newBot") onNewBot(environmentId);
            else if (step === "newTerminal") void navigate(computerLink(environmentId));
            else void navigate(terminalRouteLink(lending.reference));
          }}
        />
      )}
    </LendingContext>
  );
}
