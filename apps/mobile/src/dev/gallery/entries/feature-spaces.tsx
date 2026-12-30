// Gallery: the list of the side menu, with the computers of the board IOSSpaces.
import { View } from "react-native";

import type { ComputerRead } from "../../../inbox/computer-spaces-store.ts";
import { PlacesList, type PlacesListProps } from "../../../inbox/places-list.tsx";
import { spaceList } from "../../../inbox/space-list.ts";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  MAC_MINI,
  MACBOOK,
  NEW_COMPUTER,
  VPS,
  WORKTREES,
  type ComputerFixture,
} from "./feature-computers-fixtures.ts";

const ALL = [MACBOOK, MAC_MINI, VPS];

function groups(
  list: readonly ComputerFixture[],
  { off, ...read }: Partial<ComputerRead> & { readonly off?: string } = {},
) {
  return spaceList({
    computers: list.map(({ name }) => ({
      id: name,
      name,
      publicKey: "",
      linkedAt: new Date(0),
      online: name !== off,
      latencyMs: null,
      lastSeenAt: new Date(FIXED_NOW - 3 * 60 * 60_000),
      generation: name,
    })),
    reads: Object.fromEntries(
      list.map(({ name, directory, layouts }) => [
        name,
        {
          kind: "ready" as const,
          directory,
          layouts,
          failedCoreIds: new Set<string>(),
          loading: false,
          trouble: undefined,
          retry: noop,
          // Only the last computer is in trouble.
          ...(name === list.at(-1)?.name && read),
        },
      ]),
    ),
    entriesOf: (id) => list.find(({ name }) => name === id)?.entries ?? [],
    now: FIXED_NOW,
  });
}

const STATES: Readonly<Record<string, Partial<PlacesListProps>>> = {
  open: {},
  oneComputer: { groups: groups([MACBOOK]) },
  worktrees: { groups: groups([WORKTREES]) },
  offline: { groups: groups(ALL, { off: "vps-tokyo" }) },
  reconnecting: { groups: groups(ALL, { trouble: "reconnecting" }) },
  access: { groups: groups(ALL, { kind: "waiting", directory: undefined }) },
  noConnection: { note: "No connection. This is from 2 minutes ago." },
  noSpace: { groups: groups([NEW_COMPUTER]) },
  loading: { groups: [], loading: true },
};

export const placesGalleryEntry: GalleryEntry = {
  component: "PlacesList",
  states: Object.entries(STATES).map(([state, props]) => ({
    label: `state=${state}`,
    render: () => (
      <View className="h-[720px]">
        <PlacesList
          service={new URL("https://gallery.invalid")}
          groups={groups(ALL)}
          loading={false}
          note={undefined}
          chosen="all"
          creating={false}
          onChoose={noop}
          onAccess={noop}
          onRetry={noop}
          onNewSpace={noop}
          onAddComputer={noop}
          name="zio-314"
          onSettings={noop}
          onAccounts={noop}
          {...props}
        />
      </View>
    ),
  })),
};
