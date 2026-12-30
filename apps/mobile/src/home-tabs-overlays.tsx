// What lies over the tabs: Settings, and the sheets for something new.
import type { ComponentProps } from "react";

import { AccountsSheet } from "./account/accounts-sheet.tsx";
import { NewBotModal } from "./bots/new-bot-sheet.tsx";
import type { useAccountBots } from "./bots/use-account-bots.ts";
import { ComposeSheet } from "./compose/compose-sheet.tsx";
import type { SettingsPage } from "./settings/settings-page.ts";
import { SettingsScreen } from "./settings/settings-screen.tsx";
import { planPurchase } from "./workspaces/storekit-upgrade.ts";

type AccountBots = ReturnType<typeof useAccountBots>;

export interface HomeOverlaysProps {
  readonly accountBots: AccountBots;
  readonly newBot: {
    readonly open: boolean;
    readonly computers: ComponentProps<typeof NewBotModal>["computers"];
    readonly onClose: () => void;
    readonly onSeePlans: () => void;
    readonly openBot: (ref: { environmentId: string; botId: string }) => void;
  };
  readonly compose: ComponentProps<typeof ComposeSheet>;
  readonly accounts: ComponentProps<typeof AccountsSheet>;
  /** The page that Settings opens with; undefined while it is closed. */
  readonly settingsPage: SettingsPage | undefined;
  readonly settings: Omit<ComponentProps<typeof SettingsScreen>, "initialPage">;
}

export function HomeOverlays({
  accountBots,
  newBot,
  compose,
  accounts,
  settingsPage,
  settings,
}: HomeOverlaysProps) {
  return (
    <>
      <NewBotModal
        visible={newBot.open}
        computers={newBot.computers}
        cloudUsage={accountBots.cloudUsage}
        existingCount={accountBots.entries.length}
        onClose={newBot.onClose}
        onUpgrade={
          planPurchase &&
          (() => {
            newBot.onClose();
            newBot.onSeePlans();
          })
        }
        onProvisionCloud={() => accountBots.provisionCloudEnvironment()}
        onCreate={async (environmentId, request) => {
          const created = await accountBots.createBotOnEnvironment(environmentId, request);
          newBot.openBot({ environmentId, botId: created.id });
        }}
      />
      <ComposeSheet {...compose} />
      <AccountsSheet {...accounts} />
      {settingsPage && (
        <SettingsScreen key={settingsPage} {...settings} initialPage={settingsPage} />
      )}
    </>
  );
}
