import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts } from "sigo-native";

import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
import { BOT_TASK_PROJECTION } from "./palette-fixture-data.ts";

const shortcuts = await SigoShortcuts.snapshot();

mount(() => (
  <Window id="palette-bot-task" title="Palette Bot task" defaultSize={{ width: 1000, height: 700 }}>
    {() => (
      <CommandPaletteOverlay
        shortcuts={shortcuts}
        fixtureOpen
        fixtureProjection={BOT_TASK_PROJECTION}
      />
    )}
  </Window>
));
