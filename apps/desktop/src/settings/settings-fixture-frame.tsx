import { type JSX, signal, Storage, View } from "nsh";

import { fixtureShellSignals, makeFixtureShellSnapshot } from "../shell/fixture-snapshots.ts";
import { type DesktopSettingsSection, SettingsContent } from "./index.ts";
import { makeSettingsAccountSnap } from "./settings-account-fixture-data.ts";

/** The board state and theme that a fixture was opened with. */
export async function readFixtureBoot(): Promise<{
  readonly state: Readonly<Record<string, unknown>>;
  readonly theme: "dark" | "light";
}> {
  const raw = await Storage.getItem("sigo_fixture_state");
  const theme = (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
  return { state: raw ? (JSON.parse(raw) as Record<string, unknown>) : {}, theme };
}

/** One page in the Settings window, with its sidebar. */
export function SettingsFixtureFrame(props: {
  readonly section: DesktopSettingsSection;
  readonly theme: "dark" | "light";
  readonly signedIn: boolean;
  /** As tall as a board that shows a long page whole. */
  readonly tall?: boolean;
  readonly page: () => JSX.Element;
}) {
  const theme = signal(props.theme);
  const shell = signal(makeFixtureShellSnapshot(true));
  const account = signal(makeSettingsAccountSnap(props.signedIn));
  return (
    <View class={`m-auto w-[760px] ${props.tall ? "h-[960px]" : "h-[560px]"} bg-surface-ground`}>
      <SettingsContent
        activeSection={() => props.section}
        onSelectSection={() => {}}
        theme={theme}
        snapshot={fixtureShellSignals(shell)}
        account={account}
        pageSlots={{ [props.section]: props.page }}
      />
    </View>
  );
}
