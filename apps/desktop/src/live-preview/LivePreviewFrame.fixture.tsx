import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LivePreviewState, LivePreviewWindowVm } from "sigo-native";

import { Button } from "../ui/index.ts";
import { LIVE_PREVIEW_HEADER_HEIGHT, LivePreviewFrame } from "./LivePreviewFrame.tsx";

export const FIXTURE_BOARD = "DeskLivePreview";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1120, height: 760 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "ready" },
  { state: "opening" },
  { state: "slow" },
  { state: "waking" },
  { state: "reconnecting" },
  { state: "offline" },
  { state: "offlineAtOpen" },
  { state: "serverStopped" },
  { state: "expired" },
  { state: "unavailable" },
] as const;

const STATES: readonly LivePreviewState[] = FIXTURE_STATES.map(({ state }) => state);
const theme = (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
const rawState = await Storage.getItem("sigo_fixture_state");
const wanted: unknown = rawState === null ? undefined : JSON.parse(rawState);
const first = STATES.find(
  (state) =>
    typeof wanted === "object" && wanted !== null && "state" in wanted && wanted.state === state,
);
/** The board shows the window alone; the controls are for the tests. */
const interactive = rawState === null;
setColorScheme(theme);

/** The board names the computer that each state is likely on. */
const onCloud = (state: LivePreviewState) => ["opening", "slow", "waking"].includes(state);

function vm(state: LivePreviewState): LivePreviewWindowVm {
  return {
    id: "live-preview-1",
    focusRequest: 0,
    title: "Safari pay click",
    computer: onCloud(state) ? "Cloud computer" : "Mac mini",
    bot: "Sentry on-call",
    state,
    hasWords: true,
    history: { canGoBack: true, canGoForward: false },
    hasTerminal: true,
  };
}

const preview = signal<LivePreviewWindowVm>(vm(first ?? "ready"));
const did = signal("nothing");

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="DeskLivePreview Fixture"
    defaultSize={FIXTURE_SIZE}
    titleBar={{
      style: "hidden",
      height: LIVE_PREVIEW_HEADER_HEIGHT,
      controlsOffset: { x: 18, y: 16 },
    }}
  >
    {() => (
      <>
        <LivePreviewFrame
          preview={preview}
          page={(shown) => (
            // Stands for the user's own site, which keeps its own colors.
            <View
              testID="fixture-page"
              class="absolute inset-0 items-center justify-center"
              style={{ visibility: shown() ? "visible" : "hidden" }}
            >
              <Text class="text-(--text-title-lg) text-fg">Checkout</Text>
            </View>
          )}
          onBack={() => did.set("back")}
          onForward={() => did.set("forward")}
          onReload={() => did.set("reload")}
          onAction={(action) => did.set(action)}
        />
        {interactive ? (
          <View class="h-[32px] shrink-0 flex-row items-center gap-1 bg-surface-ground">
            {STATES.map((state) => (
              <Button
                testID={`show-${state}`}
                label={state}
                onPress={() => preview.set(vm(state))}
              />
            ))}
            <Button
              testID="show-early"
              label="early"
              onPress={() => preview.set({ ...vm("opening"), hasWords: false })}
            />
            <Button
              testID="show-unknown"
              label="unknown"
              onPress={() =>
                preview.set({ ...preview(), computer: "", bot: "", hasTerminal: false })
              }
            />
            <Text testID="did">{() => `did:${did()}`}</Text>
          </View>
        ) : null}
      </>
    )}
  </Window>
));
