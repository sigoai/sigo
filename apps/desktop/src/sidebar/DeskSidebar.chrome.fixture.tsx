import { mount, signal, View } from "nsh";
import type { ComputerFoldVm } from "sigo-native";

import { makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

const folds = signal<readonly ComputerFoldVm[]>([]);
const hidden = signal<readonly string[]>([]);

const bots = () => {
  const slice = makeFixtureBotsSlice("populated", "off", false, false, false);
  const shown = slice.activeBots.filter((bot) => !hidden().includes(bot.botId));
  return { ...slice, activeBots: shown, hiddenBotIds: [...hidden()] };
};

// The sidebar over a stand-in for the native controller, which keeps the folds and hidden Bots.
mount(() => (
  <View class="w-[264px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={makeFixtureSidebarSpaces}
      computerFolds={folds}
      bots={bots}
      stageMode={() => "home"}
      onOpenNewTerminal={() => {}}
      actions={{
        setComputerOpen: (environmentId, open) =>
          folds.set([
            ...folds().filter((fold) => fold.environmentId !== environmentId),
            { environmentId, open },
          ]),
        hideBot: (botId) => hidden.set([...hidden(), botId]),
        showHiddenBots: () => hidden.set([]),
      }}
    />
  </View>
));
