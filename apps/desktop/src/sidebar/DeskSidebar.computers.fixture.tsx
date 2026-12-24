import { mount, View } from "nsh";

import {
  makeFixtureApproval,
  makeFixtureInboxEntry,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { QuestionDialog } from "../ui/index.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

// Two Computers that number everything the same, with the live actions of the sidebar. The first one
// is in front.
const slice = makeFixtureSidebarSpaces();
const [self] = slice.computers;
const [space] = self?.spaces ?? [];
if (!self || !space) throw new Error("The fixture has no Space");
const on = (environmentId: string, name: string, isSelf: boolean) => ({
  ...self,
  environmentId,
  name,
  isSelf,
  spaces: [
    {
      ...space,
      environmentId,
      terminals: [
        {
          terminalId: "t1",
          coreId: space.coreId,
          title: `Agent on ${name}`,
          givenName: null,
          programKey: "claude",
          programName: "Claude",
          paneId: "p1",
          isAgent: true,
          resting: false,
        },
      ],
    },
  ],
});
const spaces = { ...slice, computers: [on("local", "Studio", true), on("mini", "Mini", false)] };
const inbox = makeFixtureSidebarInbox({
  entries: ["local", "mini"].map((environmentId) =>
    makeFixtureInboxEntry({ environmentId, coreId: space.coreId, terminalId: "t1" }),
  ),
  // Asked from outside a terminal, twice.
  approvals: ["one", "two"].map((id) =>
    makeFixtureApproval({ id, environmentId: "mini", computerName: "Mini", terminalId: "" }),
  ),
});

mount(() => (
  <View class="w-[264px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={() => spaces}
      inbox={() => inbox}
      computerFolds={() => [{ environmentId: "mini", open: true }]}
      stageMode={() => "workbench"}
      onOpenNewTerminal={() => {}}
    />
    <QuestionDialog />
  </View>
));
