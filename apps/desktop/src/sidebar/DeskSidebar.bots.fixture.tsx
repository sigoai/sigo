import { mount, View } from "nsh";

import { makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

// The live sidebar over whatever `SigoWebSurface` the test supplies: no replaced actions.
mount(() => (
  <View class="w-[264px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={makeFixtureSidebarSpaces}
      bots={() => makeFixtureBotsSlice("populated", "off", false, false, false)}
      stageMode={() => "home"}
      onOpenNewTerminal={() => {}}
      skipNativePopup
    />
  </View>
));
