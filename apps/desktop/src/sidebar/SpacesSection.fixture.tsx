import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ComputersSnapshot, SidebarSpacesSliceVm } from "sigo-native";

import { Button, getLastPopupMenuSnapshot, selectLastPopupMenuItem } from "../ui/index.ts";
import {
  makeSpacesFixtureComputers,
  makeSpacesFixtureSlice,
  SPACES_FIXTURE_NOW_MS,
} from "./spaces-fixture-data.ts";
import { SpacesSection } from "./SpacesSection.tsx";

const spacesSlice = signal<SidebarSpacesSliceVm>(makeSpacesFixtureSlice("all"));
const computersSnap = signal<ComputersSnapshot>(makeSpacesFixtureComputers("all"));
const lastAction = signal("none");
const menuProbeText = signal("menu:none");

function refreshMenuProbe() {
  const snap = getLastPopupMenuSnapshot();
  const ids = snap.items.map((item) =>
    item.kind === "separator" ? "---" : `${item.id ?? item.label ?? ""}${item.checked ? "*" : ""}`,
  );
  menuProbeText.set(`menu:${snap.menuId ?? "none"}:[${ids.join(",")}]`);
}

mount(() => (
  <Window
    id="spaces-fixture"
    title="Spaces Section Fixture"
    defaultSize={{ width: 320, height: 720 }}
  >
    {() => (
      <View class="flex-1 flex-col gap-2 p-2 bg-surface-ground">
        <Text testID="spaces-last-action" class="text-(--text-caption) text-fg-muted">
          {() => `Action: ${lastAction()}`}
        </Text>
        <Text testID="spaces-menu-probe" class="text-(--text-caption) text-fg-muted">
          {() => menuProbeText()}
        </Text>
        <View class="flex-row flex-wrap gap-1">
          <Button
            testID="btn-read-menu"
            size="sm"
            label="Read menu"
            onPress={() => refreshMenuProbe()}
          />
          <Button
            testID="btn-pick-filter-this"
            size="sm"
            label="Pick this"
            onPress={() => {
              selectLastPopupMenuItem("filter-this");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-filter-all"
            size="sm"
            label="Pick all"
            onPress={() => {
              selectLastPopupMenuItem("filter-all");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-finder"
            size="sm"
            label="Pick Finder"
            onPress={() => {
              selectLastPopupMenuItem("space-open-in-finder");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-rename"
            size="sm"
            label="Pick Rename"
            onPress={() => {
              selectLastPopupMenuItem("space-rename");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-copy-path"
            size="sm"
            label="Pick Copy path"
            onPress={() => {
              selectLastPopupMenuItem("space-copy-path");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-new-worktree"
            size="sm"
            label="Pick New worktree"
            onPress={() => {
              selectLastPopupMenuItem("space-new-worktree");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-computer-settings"
            size="sm"
            label="Pick settings"
            onPress={() => {
              selectLastPopupMenuItem("computer-settings");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-my-computers"
            size="sm"
            label="Pick My computers"
            onPress={() => {
              selectLastPopupMenuItem("computer-show-in-my-computers");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-pick-new-space"
            size="sm"
            label="Pick New Space"
            onPress={() => {
              selectLastPopupMenuItem("computer-new-space");
              refreshMenuProbe();
            }}
          />
          <Button
            testID="btn-activate-non-git"
            size="sm"
            label="Focus non-Git"
            onPress={() => {
              const cur = spacesSlice();
              const nextComputers = [];
              for (const c of cur.computers) {
                const nextSpaces = [];
                for (const s of c.spaces) {
                  nextSpaces.push({ ...s, active: s.spaceId === "space-notes" });
                }
                nextComputers.push({ ...c, spaces: nextSpaces });
              }
              spacesSlice.set({
                ...cur,
                activeSpaceId: "space-notes",
                computers: nextComputers,
              });
            }}
          />
        </View>
        <View class="flex-1 flex-col overflow-hidden">
          <SpacesSection
            spaces={spacesSlice}
            computers={computersSnap}
            nowMs={SPACES_FIXTURE_NOW_MS}
            skipNativePopup={true}
            onSelectSpace={(spaceId) => lastAction.set(`select:${spaceId}`)}
            onRenameSpace={(spaceId, name) => {
              lastAction.set(`rename:${spaceId}:${name}`);
              const cur = spacesSlice();
              const nextComputers = [];
              for (const c of cur.computers) {
                const nextSpaces = [];
                for (const s of c.spaces) {
                  nextSpaces.push(s.spaceId === spaceId ? { ...s, displayName: name } : s);
                }
                nextComputers.push({ ...c, spaces: nextSpaces });
              }
              spacesSlice.set({
                ...cur,
                computers: nextComputers,
              });
            }}
            onCreateSpace={(envId, machineId) =>
              lastAction.set(machineId ? `create:${envId}:${machineId}` : `create:${envId}`)
            }
            onOpenWorktreePicker={(spaceId, mode) => lastAction.set(`worktree:${mode}:${spaceId}`)}
            onShowInMyComputers={() => lastAction.set("my-computers")}
            onOpenComputerSettings={() => lastAction.set("computer-settings")}
            onSetFilter={(filter) => {
              lastAction.set(`filter:${filter}`);
              spacesSlice.set(makeSpacesFixtureSlice(filter));
              computersSnap.set(makeSpacesFixtureComputers(filter));
            }}
            onRetryComputer={(envId) => lastAction.set(`retry:${envId}`)}
            onOpenInFinder={(path) => lastAction.set(`finder:${path}`)}
          />
        </View>
      </View>
    )}
  </Window>
));
