import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { PaneOverviewSliceVm } from "sigo-native";

import { FIXTURE_NOW, makeCard, makeOverview } from "./pane-fixtures.ts";
import { giveLetters, type PaneWords } from "./pane-overview-model.ts";
import { PaneOverview } from "./PaneOverview.tsx";

const state = JSON.parse((await Storage.getItem("sigo_fixture_state")) ?? "{}") as Record<
  string,
  unknown
>;
setColorScheme((await Storage.getItem("sigo_fixture_theme")) === "dark" ? "dark" : "light");

const many = Array.from({ length: 30 }, (_, index) => makeCard(`m${index}`, `t${index}`));
const overview = signal<PaneOverviewSliceVm>(
  makeOverview({
    ...(state["offline"] === true && { online: false }),
    ...(state["many"] === true && { panes: many }),
  }),
);
const words = signal<ReadonlyMap<string, PaneWords>>(
  new Map(
    state["loading"] === true
      ? []
      : [
          ["p3", { lastLine: "09:40:30 hmr update /src/reply.tsx" }],
          ["p4", { asked: "Go through all 64 shortcuts" }],
        ],
  ),
);
const last = signal("");

mount(() => (
  <Window id="fixture" title="PaneOverview Fixture" defaultSize={{ width: 1440, height: 900 }}>
    {() => (
      <View class="flex-1 bg-surface-ground">
        <PaneOverview
          overview={overview}
          words={words}
          letters={() =>
            giveLetters(
              new Map(),
              overview().panes.map(({ paneId }) => paneId),
            )
          }
          previousPaneId="p4"
          plain={state["plain"] === true}
          keyboard={() => 0}
          now={() => FIXTURE_NOW}
          onChoose={(id) => last.set(`choose ${id}`)}
          onClosePane={(id) => {
            last.set(`close ${id}`);
            overview.set({
              ...overview(),
              panes: overview().panes.filter(({ paneId }) => paneId !== id),
            });
          }}
          onSearchEverywhere={(query) => last.set(`everywhere ${query}`)}
          onLeave={() => last.set("leave")}
        />
        <Text testID="last" class="absolute bottom-0 left-0 text-(--text-caption) text-fg-muted">
          {last()}
        </Text>
      </View>
    )}
  </Window>
));
