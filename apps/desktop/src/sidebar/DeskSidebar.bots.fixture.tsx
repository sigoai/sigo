import { mount, View } from "nsh";

import {
  makeFixtureInboxEntry,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

const task = (taskId: string, over: Parameters<typeof makeFixtureInboxEntry>[0]) =>
  makeFixtureInboxEntry({
    target: { kind: "botTask", environmentId: "env-local", botId: "bot-sentry", taskId },
    group: "Done",
    state: "Done",
    ...over,
  });
const inbox = {
  ...makeFixtureSidebarInbox(),
  entries: [
    task("waiting", { group: "Needs you", state: "Needs you" }),
    task("seen", { unread: false }),
    task("finished", {}),
  ],
};

// The live sidebar over whatever `SigoWebSurface` the test supplies: no replaced actions.
mount(() => (
  <View class="w-[264px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={makeFixtureSidebarSpaces}
      inbox={() => inbox}
      bots={() => makeFixtureBotsSlice("populated", "off", false, false, false)}
      stageMode={() => "home"}
      onOpenNewTerminal={() => {}}
      skipNativePopup
    />
  </View>
));
