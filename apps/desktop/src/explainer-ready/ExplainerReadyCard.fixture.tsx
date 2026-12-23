import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { type ExplainerReadyCardVm, type ExplainerReadySnapshot, SigoShortcuts } from "sigo-native";

import { Button } from "../ui/index.ts";
import { PaneReadyExplainer } from "./ExplainerReadyCard.tsx";
import { connectReadyExplainers } from "./ready-explainers.ts";

export const FIXTURE_BOARD = "DeskExplainerReader";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 677, height: 420 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{ view: "ready" }] as const;

/** One transparent pixel: the tests look for the picture, not at it. */
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const theme = (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
/** The board shows the card alone; the controls are for the tests. */
const interactive = (await Storage.getItem("sigo_fixture_state")) === null;
setColorScheme(theme);

const CARD: ExplainerReadyCardVm = {
  paneId: "p1",
  explainerId: "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10",
  title: "How a terminal reaches your phone",
  thumbnail: "",
  cursorTop: 72,
  cursorBottom: 89,
};
const cards = signal<ExplainerReadySnapshot>({ cards: [CARD] });
const focused = signal(true);
const answer = signal("none");
connectReadyExplainers({ cards, shortcuts: await SigoShortcuts.snapshot() });

function change(patch: Partial<ExplainerReadyCardVm>): void {
  cards.set({ cards: [{ ...CARD, ...cards().cards[0], ...patch }] });
}

function finish(next: string): void {
  answer.set(next);
  cards.set({ cards: [] });
}

mount(() => (
  <Window id="fixture" title="DeskExplainerReader Fixture" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 flex-col bg-surface-terminal">
      {interactive ? (
        <View class="h-[40px] flex-row gap-1">
          <Button testID="btn-picture" label="P" onPress={() => change({ thumbnail: PICTURE })} />
          <Button
            testID="btn-prompt-low"
            label="L"
            onPress={() => change({ cursorTop: 340, cursorBottom: 357 })}
          />
          <Button testID="btn-blur" label="B" onPress={() => focused.set(false)} />
          <Text>{`answer:${answer()}`}</Text>
        </View>
      ) : null}
      <View testID="fixture-pane" class="relative flex-1">
        <PaneReadyExplainer
          paneId="p1"
          focused={focused}
          onOpen={() => finish("open")}
          onLater={() => finish("later")}
        />
        <PaneReadyExplainer paneId="p2" focused={() => false} />
      </View>
    </View>
  </Window>
));
