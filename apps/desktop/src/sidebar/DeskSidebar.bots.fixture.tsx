import { mount, View } from "nsh";

import { makeFixtureSidebarInbox, makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

// The live sidebar over whatever `SigoWebSurface` the test supplies: no replaced actions.
mount(() => (
  <View class="w-[264px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={makeFixtureSidebarSpaces}
      inbox={makeFixtureSidebarInbox}
      bots={() => makeFixtureBotsSlice("populated", "off", false, false, false)}
      stageMode={() => "workbench"}
      onOpenNewTerminal={() => {}}
      skipNativePopup
    />
  </View>
));
