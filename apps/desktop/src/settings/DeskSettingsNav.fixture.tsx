import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  DeskSettingsNav,
  type DesktopSettingsSection,
  normalizeDesktopSettingsSection,
  type SettingsPlanTag,
} from "./index.ts";

/**
 * Screenshot & component matrix fixture for `DeskSettingsNav` (`docs/design/DeskSettingsNav.dc.html`,
 * Decision 0158, SIGO-1119).
 */
export const FIXTURE_BOARD = "DeskSettingsNav";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 208, height: 344 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { page: "general", platform: "desktop", signedIn: "true" },
  { page: "appearance", platform: "desktop", signedIn: "true" },
  { page: "account", platform: "desktop", signedIn: "true" },
  { page: "computer", platform: "desktop", signedIn: "true", computerNotice: "true" },
  { page: "appearance", platform: "desktop", signedIn: "false" },
] as const;

async function readState() {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) {
      return {
        page: "appearance" as DesktopSettingsSection,
        signedIn: true,
        computerNotice: false,
        planTag: "Pro" as SettingsPlanTag,
      };
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const signedIn = parsed["signedIn"] !== "false" && parsed["signedIn"] !== false;
    const rawPage = typeof parsed["page"] === "string" ? parsed["page"] : "appearance";
    const planTag: SettingsPlanTag =
      parsed["planTag"] === "Free" || parsed["planTag"] === "Max" ? parsed["planTag"] : "Pro";
    return {
      page: normalizeDesktopSettingsSection(rawPage, signedIn),
      signedIn,
      computerNotice: parsed["computerNotice"] === "true" || parsed["computerNotice"] === true,
      planTag,
    };
  } catch {
    return {
      page: "appearance" as DesktopSettingsSection,
      signedIn: true,
      computerNotice: false,
      planTag: "Pro" as SettingsPlanTag,
    };
  }
}

const boot = await readState();
const activeSection = signal<DesktopSettingsSection>(boot.page);
const signedIn = signal(boot.signedIn);
const accountName = signal("zio-314");
const planTag = signal<SettingsPlanTag>(boot.planTag);
const computerNotice = signal(boot.computerNotice);

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskSettingsNav Fixture">
    {() => (
      <View class="flex-1 bg-surface-card-dim py-2">
        <DeskSettingsNav
          activeSection={activeSection}
          onSelectSection={(next) => activeSection.set(next)}
          signedIn={signedIn}
          accountName={accountName}
          planTag={planTag}
          computerNotice={computerNotice}
        />
      </View>
    )}
  </Window>
));
