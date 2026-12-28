import { mount, View } from "nsh";

import {
  makeFixturePageSurface,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

// The live sidebar over whatever `SigoWebSurface` the test supplies: no replaced actions.
mount(() => (
  <View class="w-[232px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={makeFixtureSidebarSpaces}
      inbox={makeFixtureSidebarInbox}
      bots={() => makeFixtureBotsSlice("populated")}
      webSurface={() => makeFixturePageSurface("/?bot=new&env=env-local")}
      stageMode={() => "webSurface"}
      onOpenNewTerminal={() => {}}
      skipNativePopup
    />
  </View>
));
