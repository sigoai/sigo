// Feature Gallery entry for `IOSSettings`: every page in the frame of its platform, and the window from 740 wide.
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { useWindowDimensions, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { AccountPage, OpenPage, PlanPage } from "../../../settings/account-pages.tsx";
import { AppearancePage } from "../../../settings/appearance-page.tsx";
import { KeyboardPage } from "../../../settings/keyboard-page.tsx";
import { NotificationsPage } from "../../../settings/notifications-page.tsx";
import { PaywallScreen } from "../../../settings/paywall-screen.tsx";
import {
  AndroidPage,
  SettingsSheetBody,
  SettingsWindowBody,
} from "../../../settings/settings-frames.tsx";
import { parentPage, type SettingsPage } from "../../../settings/settings-page.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { MODELS_VIEWS, ModelsPageDemo } from "./feature-bots-models.tsx";

const ACCOUNT = { name: "Zoe Lin", email: "zoe@example.com" };
const SERVICE = new URL("https://sigo.example.com");
const USAGE = { plan: "pro", usedSeconds: 1440, limitSeconds: 3600 } as const;

/** Nothing is asked of a service: the pages show what they are given. */
const offline = createSigoQueryClient();
offline.setDefaultOptions({ queries: { enabled: false } });

const STATES = {
  open: "open",
  account: "account",
  plan: "plan",
  plans: "plans",
  notifications: "notifications",
  notificationsOff: "notifications",
  appearance: "appearance",
  keyboard: "keyboard",
  models: "models",
} as const satisfies Readonly<Record<string, SettingsPage>>;

function SettingsDemo({
  start,
  permission,
  wide,
}: {
  readonly start: SettingsPage;
  readonly permission: "allowed" | "denied";
  readonly wide?: "window" | "fold";
}) {
  const [page, setPage] = useState<SettingsPage>(start);
  const [quiet, setQuiet] = useState(true);
  const android = useMobilePlatform() === "android";
  const device = android ? "phone" : "iPhone";
  const { height } = useWindowDimensions();
  const back = () => setPage(parentPage(page) ?? "open");

  function render(shown: SettingsPage) {
    switch (shown) {
      case "open":
        return <OpenPage account={ACCOUNT} onOpen={setPage} />;
      case "account":
        return (
          <AccountPage
            service={SERVICE}
            account={ACCOUNT}
            usage={USAGE}
            onOpen={setPage}
            onSignOut={noop}
            onDelete={() => Promise.resolve()}
          />
        );
      case "plan":
        return (
          <PlanPage
            usage={USAGE}
            failed={false}
            onRetry={noop}
            onCompare={() => setPage("plans")}
          />
        );
      case "plans":
        return <PaywallScreen currentPlan="free" onDone={back} />;
      case "notifications":
        return (
          <NotificationsPage
            permission={permission}
            device={device}
            onAllow={noop}
            quiet={quiet}
            onQuiet={setQuiet}
            syncFailed={false}
          />
        );
      case "appearance":
        return <AppearancePage />;
      case "keyboard":
        return <KeyboardPage device={device} canDictate />;
      case "models":
        return <ModelsPageDemo view={MODELS_VIEWS.connected} />;
      case "device":
        return null;
    }
  }

  const frame = { page, onPage: setPage, onClose: noop };
  return (
    <QueryClientProvider client={offline}>
      {wide ? (
        <SettingsWindowBody {...frame} account={ACCOUNT} fold={wide === "fold"}>
          {render}
        </SettingsWindowBody>
      ) : android ? (
        <View style={{ height }}>
          <AndroidPage page={page} onBack={back}>
            {render(page)}
          </AndroidPage>
        </View>
      ) : (
        <View className="overflow-hidden rounded-[38px] bg-surface-modal pb-[34px]">
          <SettingsSheetBody {...frame} bodyHeight={height * 0.75}>
            {render}
          </SettingsSheetBody>
        </View>
      )}
    </QueryClientProvider>
  );
}

export const settingsFeatureEntries: readonly GalleryEntry[] = [
  {
    component: "SettingsScreen",
    states: Object.entries(STATES).map(([state, page]) => ({
      label: `state=${state}`,
      render: () => (
        <SettingsDemo
          start={page}
          permission={state === "notificationsOff" ? "denied" : "allowed"}
        />
      ),
    })),
  },
  {
    component: "SettingsWindow",
    states: (["window", "fold"] as const).flatMap((wide) =>
      Object.entries(STATES).map(([state, page]) => ({
        label: `wide=${wide} state=${state}`,
        render: () => (
          <SettingsDemo
            wide={wide}
            start={page}
            permission={state === "notificationsOff" ? "denied" : "allowed"}
          />
        ),
      })),
    ),
  },
];
