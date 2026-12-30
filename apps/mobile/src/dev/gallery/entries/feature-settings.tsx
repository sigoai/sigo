// Feature Gallery entry for `IOSSettings`: every page in the frame of its platform, and the window from 740 wide.
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { useWindowDimensions, View } from "react-native";

import { officialService } from "../../../account/service-choice.ts";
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
import { useGroupedGround } from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { MODELS_VIEWS, ModelsPageDemo } from "./feature-bots-models.tsx";

const ACCOUNT = { name: "Zoe Lin", email: "zoe@example.com" };
const SERVICE = officialService ?? new URL("https://api.sigo.sh");
const OWN_SERVICE = new URL("https://sigo.example.com");
const USAGE = { plan: "pro", usedSeconds: 1440, limitSeconds: 3600 } as const;

/** Nothing is asked of a service: the pages show what they are given. */
const offline = createSigoQueryClient();
offline.setDefaultOptions({ queries: { enabled: false } });

const STATES = {
  open: "open",
  account: "account",
  accountServer: "account",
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
  service,
  permission,
  wide,
}: {
  readonly start: SettingsPage;
  readonly service: URL;
  readonly permission: "allowed" | "denied";
  readonly wide?: "window" | "fold";
}) {
  const [page, setPage] = useState<SettingsPage>(start);
  const [quiet, setQuiet] = useState(true);
  const android = useMobilePlatform() === "android";
  const device = android ? "phone" : "iPhone";
  const { height } = useWindowDimensions();
  const ground = useGroupedGround();
  const back = () => setPage(parentPage(page) ?? "open");

  function render(shown: SettingsPage) {
    switch (shown) {
      case "open":
        return (
          <OpenPage
            service={service}
            account={ACCOUNT}
            usage={USAGE}
            usageFailed={false}
            permission={permission}
            onOpen={setPage}
            onSwitch={noop}
            onSignOut={noop}
          />
        );
      case "account":
        return (
          <AccountPage
            service={service}
            account={ACCOUNT}
            usage={USAGE}
            window={wide !== undefined}
            onOpen={setPage}
            onSwitch={noop}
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
        <View className="overflow-hidden rounded-[38px]" style={{ backgroundColor: ground }}>
          <SettingsSheetBody {...frame} height={height * 0.8}>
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
          service={state === "accountServer" ? OWN_SERVICE : SERVICE}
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
            service={state === "accountServer" ? OWN_SERVICE : SERVICE}
            permission={state === "notificationsOff" ? "denied" : "allowed"}
          />
        ),
      })),
    ),
  },
];
