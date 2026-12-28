import { mount, signal, Text, View } from "nsh";
import type { ComputerFoldVm } from "sigo-native";

import {
  makeFixturePageSurface,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
} from "../shell/fixture-snapshots.ts";
import { QuestionDialog } from "../ui/index.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

const folds = signal<readonly ComputerFoldVm[]>([]);
const hidden = signal<readonly string[]>([]);
const retried = signal<readonly string[]>([]);
const settings = signal("");
const botsInFront = signal(false);
const deleted = signal<readonly string[]>([]);
let deleteFailsOnce = true;

/** This computer, then one remote computer in each state that its row can say. */
const spaces = () => {
  const slice = makeFixtureSidebarSpaces();
  const [local] = slice.computers;
  const remotes = ["update_computer", "update_app", "connecting", "refused", "offline"].map(
    (status) =>
      Object.assign({}, local, {
        environmentId: status,
        name: "vps",
        isSelf: false,
        status,
        online: false,
        permissions: { canCreate: false, canRemove: false },
        spaces: [],
      }),
  );
  return { ...slice, computers: [...slice.computers, ...remotes] };
};

const bots = () => {
  const slice = makeFixtureBotsSlice("populated");
  return {
    ...slice,
    bots: slice.bots
      .filter(({ botId }) => !deleted().includes(botId))
      .map((bot) => Object.assign({}, bot, { hidden: hidden().includes(bot.botId) })),
  };
};

// The sidebar over a stand-in for the native controller, which keeps the folds and hidden Bots.
mount(() => (
  <View class="w-[232px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={spaces}
      computerFolds={folds}
      bots={bots}
      webSurface={() =>
        botsInFront() ? makeFixturePageSurface("/?bot=new&env=mac") : makeFixtureWebSurface("light")
      }
      stageMode={() => (botsInFront() ? "webSurface" : "workbench")}
      onOpenNewTerminal={() => {}}
      actions={{
        setComputerOpen: (environmentId, open) =>
          folds.set([
            ...folds().filter((fold) => fold.environmentId !== environmentId),
            { environmentId, open },
          ]),
        retryComputer: (environmentId) => retried.set([...retried(), environmentId]),
        openSettings: (section) => settings.set(section ?? ""),
        hideBot: (botId) => hidden.set([...hidden(), botId]),
        showHiddenBots: () => hidden.set([]),
        deleteBot: async (_, botId) => {
          // The first try fails, so the question says so and stays.
          if (deleteFailsOnce) {
            deleteFailsOnce = false;
            throw new Error("The computer did not answer. Try again.");
          }
          deleted.set([...deleted(), botId]);
        },
      }}
    />
    <Text testID="fixture-bots" onPress={() => botsInFront.set(true)}>
      Bots in front
    </Text>
    <Text>{() => `Retried: ${retried().join(" ")}`}</Text>
    <Text>{() => `Settings: ${settings()}`}</Text>
    <QuestionDialog />
  </View>
));
