import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts } from "sigo-native";

import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
import { QUESTION_PROJECTION } from "./palette-fixture-data.ts";

const shortcuts = await SigoShortcuts.snapshot();

mount(() => (
  <Window id="palette-question" title="Palette question" defaultSize={{ width: 1000, height: 700 }}>
    {() => (
      <CommandPaletteOverlay
        shortcuts={shortcuts}
        fixtureOpen
        fixtureProjection={QUESTION_PROJECTION}
      />
    )}
  </Window>
));
