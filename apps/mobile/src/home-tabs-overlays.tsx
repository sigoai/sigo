// What lies over the tabs: Settings, and the sheets for something new.
import type { ComponentProps } from "react";

import { AccountsSheet } from "./account/accounts-sheet.tsx";
import { NewBotSheet, type NewBotProps } from "./bots/new-bot-sheet.tsx";
import type { useAccountBots } from "./bots/use-account-bots.ts";
import { ComposeSheet } from "./compose/compose-sheet.tsx";
import type { SettingsPage } from "./settings/settings-page.ts";
import { SettingsScreen } from "./settings/settings-screen.tsx";
import { planPurchase } from "./workspaces/storekit-upgrade.ts";

type AccountBots = ReturnType<typeof useAccountBots>;

export interface HomeOverlaysProps {
  readonly accountBots: AccountBots;
  readonly newBot: {
    readonly controller: ComponentProps<typeof NewBotSheet>["controller"];
    readonly service: URL;
    readonly computers: NewBotProps["computers"];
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
      <NewBotSheet
        controller={newBot.controller}
        service={newBot.service}
        computers={newBot.computers}
        cloudUsage={accountBots.cloudUsage}
        existingCount={accountBots.entries.length}
        onUpgrade={planPurchase && newBot.onSeePlans}
        onProvisionCloud={() => accountBots.provisionCloudEnvironment()}
        onCreate={async (...asked) => (await accountBots.createBotOnEnvironment(...asked)).id}
        onCreated={(environmentId, botId) => newBot.openBot({ environmentId, botId })}
      />
      <ComposeSheet {...compose} />
      <AccountsSheet {...accounts} />
      {settingsPage && (
        <SettingsScreen key={settingsPage} {...settings} initialPage={settingsPage} />
      )}
    </>
  );
}
