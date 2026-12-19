import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../shell/fixture-snapshots.ts";
import { type AccessTokensInlineView, AccessTokensSettingsPage, SettingsDialog } from "./index.ts";
import { makeSettingsAccountSnap, makeTokensFixtureList } from "./settings-account-fixture-data.ts";

export const FIXTURE_BOARD = "DeskAccessTokens";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", view: "empty" },
  { platform: "desktop", view: "list" },
  { platform: "desktop", view: "create" },
  { platform: "desktop", view: "noExpiry" },
  { platform: "desktop", view: "created" },
  { platform: "desktop", view: "revoke" },
  { platform: "desktop", view: "limit" },
  { platform: "desktop", view: "loading" },
  { platform: "desktop", view: "error" },
] as const;

async function readBoot() {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const rawTheme = await Storage.getItem("sigo_fixture_theme");
    const theme: "dark" | "light" = rawTheme === "light" ? "light" : "dark";
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const view = typeof parsed["view"] === "string" ? parsed["view"] : "list";
    return { view, theme };
  } catch {
    return { view: "list", theme: "dark" as const };
  }
}

const boot = await readBoot();
const open = signal(true);
const theme = signal<"dark" | "light">(boot.theme);
const shellSnap = signal(makeFixtureShellSnapshot(true));
const layoutSnap = signal(makeFixtureLayoutSnapshot(boot.theme, false, false, true));
const computerSnap = signal(makeFixtureComputerSnapshot("connected"));
const accountSnap = signal(makeSettingsAccountSnap(true));

const sampleList = makeTokensFixtureList();
const isLoading = boot.view === "loading";
const isError = boot.view === "error";
const tokens = boot.view === "empty" ? [] : isLoading || isError ? undefined : sampleList;

const inlineView: AccessTokensInlineView =
  boot.view === "create" || boot.view === "noExpiry"
    ? { kind: "create" }
    : boot.view === "limit"
      ? { kind: "create", limitError: true }
      : boot.view === "created"
        ? {
            kind: "created",
            token: {
              id: "pat-new",
              name: "GitHub Actions deploy",
              displayPrefix: "sigo_pat_Ab3x",
              expiresAt: 1_804_550_400_000,
              createdAt: 1_796_774_400_000,
              token: "sigo_pat_Ab3xK9mQ2vLr7TzW4nYp8sHc1dFg6j0eXq2B",
            },
          }
        : boot.view === "revoke" && sampleList[0]
          ? { kind: "revoke", token: sampleList[0] }
          : { kind: "list" };

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskAccessTokens Fixture">
    {() => (
      <View class="relative flex-1 bg-surface-ground">
        <SettingsDialog
          open={open}
          onOpenChange={(next) => open.set(next)}
          initialSection="tokens"
          theme={theme}
          snapshot={shellSnap}
          layout={layoutSnap}
          account={accountSnap}
          computerSnapshot={computerSnap}
          pageSlots={{
            tokens: () => (
              <AccessTokensSettingsPage
                account={accountSnap}
                {...(tokens ? { initialTokens: () => tokens } : {})}
                initialLoading={() => isLoading}
                initialError={() => (isError ? "Check your network and try again." : "")}
                initialInlineView={inlineView}
                initialExpiryDays={boot.view === "noExpiry" ? null : 90}
              />
            ),
          }}
        />
      </View>
    )}
  </Window>
));
