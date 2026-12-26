// Gallery: what the Spaces page shows for each state of board IOSSpaces.
import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import { computerSpaces } from "@sigo/layout/client";
import { ScrollView, StyleSheet, View } from "react-native";

import { DirectoryNote, DirectoryShape } from "../../../account/computer-directory-note.tsx";
import { ComputerSectionHeader } from "../../../account/computer-section-header.tsx";
import { ComputerTreeSection } from "../../../account/computer-tree-section.tsx";
import { SpaceDetail } from "../../../account/space-detail.tsx";
import { resolveComputerBanner } from "../../../environment/connection-scope.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  MAC_MINI,
  MACBOOK,
  NEW_COMPUTER,
  SPLIT,
  VPS,
  WORKTREES,
  type ComputerFixture,
} from "./feature-computers-fixtures.ts";

/** When the list was read: two minutes before the Gallery opened, as on the board. */
const READ_AT = Date.now() - 2 * 60_000;
const LOST = resolveComputerBanner({
  phase: "ready",
  transport: "reconnecting",
  projection: { localCore: { state: "connected" } } as EnvironmentProjectionState,
});
const NONE_FAILED: ReadonlySet<string> = new Set();

function Computers({
  list,
  off,
  note,
  lost,
  tree = false,
}: {
  readonly list: readonly ComputerFixture[];
  readonly off?: string;
  readonly note?: "noConnection" | "loading";
  readonly lost?: string;
  /** The iPad sidebar. */
  readonly tree?: boolean;
}) {
  return (
    <ScrollView className="bg-surface-grouped" contentContainerStyle={styles.page}>
      <DirectoryNote
        readAt={note === "loading" ? undefined : READ_AT}
        failed={note !== undefined}
        checking={false}
        onRetry={noop}
      />
      {note === "loading" && <DirectoryShape />}
      {list.map((computer, index) => {
        const away = computer.name === off;
        return (
          <View key={computer.name} style={styles.section}>
            <ComputerSectionHeader
              name={computer.name}
              note={away ? "Offline 12 min" : computer.name === lost ? "Reconnecting…" : ""}
              {...(away && {
                foot: "Its agents keep running. What they do shows up here when it is back.",
              })}
              removal={{ removing: false, ask: away ? noop : undefined }}
              testID={`gallery-${computer.name}`}
            />
            <ComputerTreeSection
              directory={computer.directory}
              layouts={computer.layouts}
              loading={false}
              failed={false}
              failedCoreIds={NONE_FAILED}
              entries={computer.entries}
              off={away}
              {...(computer.name === lost && { banner: LOST, retryConnection: noop })}
              tree={tree ? { startOpen: index === 0 } : undefined}
              onNewSpace={noop}
              onOpenOutside={noop}
              onRetry={noop}
              onOpenSpace={noop}
              onOpenTerminal={noop}
            />
          </View>
        );
      })}
    </ScrollView>
  );
}

/** The first Space of a computer, as its page shows it. */
function SpacePage({ of }: { readonly of: ComputerFixture }) {
  const [space] = computerSpaces(of.directory.cores, of.layouts);
  return (
    space && (
      <SpaceDetail
        space={space}
        directory={of.directory}
        layout={of.layouts[0]}
        inboxes={[
          {
            computer: { id: of.name, name: of.name, online: true },
            connected: true,
            refused: undefined,
            inbox: { entries: [...of.entries], fallback: null },
          },
        ]}
        loading={false}
        failed={false}
        active={false}
        onAddTerminal={noop}
        onRetry={noop}
        onOpenTerminal={noop}
      />
    )
  );
}

const ALL = [MACBOOK, MAC_MINI, VPS];

export const computersFeatureEntries: readonly GalleryEntry[] = [
  {
    component: "SpacesHome",
    states: [
      { label: "state=open", render: () => <Computers list={ALL} /> },
      { label: "state=nothingRuns", render: () => <Computers list={[NEW_COMPUTER]} /> },
      { label: "iPad sidebar", render: () => <Computers list={[WORKTREES]} tree /> },
      { label: "state=worktrees", render: () => <Computers list={[WORKTREES]} /> },
      { label: "state=offline", render: () => <Computers list={[VPS, MACBOOK]} off="vps-tokyo" /> },
      { label: "state=reconnecting", render: () => <Computers list={ALL} lost="MacBook Pro" /> },
      { label: "state=noConnection", render: () => <Computers list={ALL} note="noConnection" /> },
      { label: "state=loading", render: () => <Computers list={[]} note="loading" /> },
    ],
  },
  {
    component: "SpaceDetail",
    states: [
      { label: "state=open", render: () => <SpacePage of={MACBOOK} /> },
      { label: "state=split", render: () => <SpacePage of={SPLIT} /> },
      { label: "state=nothingRuns", render: () => <SpacePage of={MAC_MINI} /> },
    ],
  },
];

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingBottom: 24, gap: 8 },
  section: { gap: 8 },
});
