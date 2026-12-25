// Gallery: what the Computers page shows for each state of board IOSSpaces.
import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import { ScrollView, StyleSheet, View } from "react-native";

import { DirectoryNote, DirectoryShape } from "../../../account/computer-directory-note.tsx";
import { ComputerSectionHeader } from "../../../account/computer-section-header.tsx";
import { ComputerTreeSection } from "../../../account/computer-tree-section.tsx";
import { resolveComputerBanner } from "../../../environment/connection-scope.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  MAC_MINI,
  MACBOOK,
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
}: {
  readonly list: readonly ComputerFixture[];
  readonly off?: string;
  readonly note?: "noConnection" | "loading";
  readonly lost?: string;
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
              startOpen={index === 0}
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

const ALL = [MACBOOK, MAC_MINI, VPS];

export const computersFeatureEntries: readonly GalleryEntry[] = [
  {
    component: "ComputersHome",
    states: [
      { label: "state=open", render: () => <Computers list={ALL} /> },
      { label: "state=worktrees", render: () => <Computers list={[WORKTREES]} /> },
      { label: "state=offline", render: () => <Computers list={[VPS, MACBOOK]} off="vps-tokyo" /> },
      { label: "state=reconnecting", render: () => <Computers list={ALL} lost="MacBook Pro" /> },
      { label: "state=noConnection", render: () => <Computers list={ALL} note="noConnection" /> },
      { label: "state=loading", render: () => <Computers list={[]} note="loading" /> },
    ],
  },
];

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingBottom: 24, gap: 8 },
  section: { gap: 8 },
});
