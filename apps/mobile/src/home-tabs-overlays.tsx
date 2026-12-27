// Home overlays: new-Bot sheet and the one-by-one queue.
import type { TerminalReference } from "@sigo/terminals/contract";

import { NewBotModal } from "./bots/new-bot-sheet.tsx";
import type { useAccountBots } from "./bots/use-account-bots.ts";
import { MobileQueueScreen } from "./inbox/mobile-queue-screen.tsx";
import { planPurchase } from "./workspaces/storekit-upgrade.ts";

type AccountBots = ReturnType<typeof useAccountBots>;

export interface HomeOverlaysProps {
  readonly service: URL;
  readonly accountBots: AccountBots;
  readonly openTerminal: (reference: TerminalReference, title?: string) => void;
  readonly terminalAttentionEntries: Parameters<typeof MobileQueueScreen>[0]["terminalEntries"];
  readonly overlays: {
    readonly newBot: {
      readonly open: boolean;
      readonly computers: AccountBots["entries"] extends never
        ? never
        : Parameters<typeof NewBotModal>[0]["computers"];
      readonly existingCount: number;
      readonly onOpen: () => void;
      readonly onClose: () => void;
      readonly onOpenSettings: () => void;
      readonly openBot: (ref: { environmentId: string; botId: string }) => void;
    };
    readonly queue: {
      readonly open: boolean;
      readonly onClose: () => void;
    };
  };
}

export function HomeOverlays(props: HomeOverlaysProps) {
  const { service, accountBots, openTerminal, overlays } = props;
  return (
    <>
      <NewBotModal
        visible={overlays.newBot.open}
        computers={overlays.newBot.computers}
        cloudUsage={accountBots.cloudUsage}
        existingCount={overlays.newBot.existingCount}
        onClose={() => overlays.newBot.onClose()}
        onUpgrade={
          planPurchase &&
          (() => {
            overlays.newBot.onClose();
            overlays.newBot.onOpenSettings();
          })
        }
        onProvisionCloud={() => accountBots.provisionCloudEnvironment()}
        onCreate={async (environmentId, request) => {
          const created = await accountBots.createBotOnEnvironment(environmentId, request);
          overlays.newBot.openBot({ environmentId, botId: created.id });
        }}
      />
      <MobileQueueScreen
        visible={overlays.queue.open}
        service={service}
        terminalEntries={props.terminalAttentionEntries}
        onClose={() => overlays.queue.onClose()}
        onOpenTerminal={(reference, title) => openTerminal(reference, title)}
      />
    </>
  );
}
