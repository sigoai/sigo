import { mount, signal, Text, View } from "nsh";
import type { LayoutShellSnapshot } from "sigo-native";

import {
  fixtureShellSignals,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../../shell/fixture-snapshots.ts";
import { DEFAULT_PANE_FIXTURE_BOOT, mapBootToFixtureSlice } from "./pane-chrome-fixture-data.ts";
import { NO_PANE_SPACE } from "./pane-space.ts";
import { PaneChrome } from "./PaneChrome.tsx";

// A card in Resize mode, at the widths where its keys lose their words and at the smallest one.
const layout = signal<LayoutShellSnapshot>(makeFixtureLayoutSnapshot("dark", false, true));
const slice = mapBootToFixtureSlice(DEFAULT_PANE_FIXTURE_BOOT);
const width = signal(960);

mount(() => (
  <View class="flex-1 bg-surface-ground">
    {[260, 259, 96].map((next) => (
      <View
        testID={`resize-at-${next}`}
        role="button"
        onPress={() => {
          width.set(next);
          layout.set({
            ...layout(),
            stagePanes: (layout().stagePanes ?? []).map((rect) =>
              Object.assign({}, rect, { width: next }),
            ),
            paneResize: { paneId: "p1", dividers: [], stoppedId: 0, stoppedPaneId: "" },
          });
        }}
      >
        <Text>{`Resize at ${next}`}</Text>
      </View>
    ))}
    <View style={{ width: width(), height: 200 }}>
      <PaneChrome
        paneId="p1"
        layout={layout}
        snapshot={fixtureShellSignals(() => makeFixtureShellSnapshot(true))}
        paneSlice={() => slice}
        around={{
          space: () => NO_PANE_SPACE,
          split: () => true,
          tucked: () => [],
          files: null,
        }}
        skipNativeMenuPopup
      />
    </View>
  </View>
));
