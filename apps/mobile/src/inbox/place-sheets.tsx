// The sheets about places: the Spaces, a new Space, another computer, and what one computer needs before it opens.
import { useStore } from "@sigo/state/react";
import { useEffect } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddComputerSheet } from "../account/add-computer-sheet.tsx";
import { ComputerAccessBody } from "../account/computer-access-body.tsx";
import { spaceKeyOf } from "../account/computer-tree.ts";
import type { Computer } from "../account/use-computers.ts";
import { useNewSpace } from "../account/use-new-space.ts";
import { useSplitLayout } from "../split/use-split-layout.ts";
import {
  ChoiceSheet,
  PopoverSheet,
  Sheet,
  SheetHeader,
  useSheet,
  type SheetController,
} from "../ui/index.ts";
import { computerSpacesStore } from "./computer-spaces-store.ts";
import { accessNote, type SpaceListGroup } from "./space-list.ts";
import { SpacesSheetBody } from "./spaces-sheet.tsx";
import { chooseSpace, showComputer, terminalsSpaceStore } from "./terminals-space-store.ts";
import type { ChosenPlace } from "./use-terminals.ts";

/** The bar with the switcher, under which the panel hangs. */
const BAR = 50;

export function PlaceSheets({
  service,
  spaces,
  computers,
  groups,
  chosen,
  loading,
  note,
  live,
  networkEpoch,
  accountName,
  inPage,
  onRetry,
  onConfirmDevice,
  onSettings,
}: {
  readonly service: URL;
  /** The sheet that the name in the bar opens. It answers with what comes next, once the sheet is gone. */
  readonly spaces: SheetController<() => void>;
  readonly computers: readonly Computer[];
  readonly groups: readonly SpaceListGroup[];
  readonly chosen: ChosenPlace | undefined;
  readonly loading: boolean;
  readonly note: string | undefined;
  readonly live: boolean;
  readonly networkEpoch: number;
  readonly accountName: string;
  /** The page itself already says what this computer needs. */
  readonly inPage: string | undefined;
  readonly onRetry: (environmentId?: string) => void;
  readonly onConfirmDevice: () => void;
  readonly onSettings: () => void;
}) {
  const addComputer = useSheet();
  const chooseHost = useSheet<string>();
  const access = useSheet();
  const newSpace = useNewSpace(service, ({ environmentId, ...space }) =>
    chooseSpace(spaceKeyOf(environmentId, space), environmentId),
  );
  // A new Space goes to the computer in front; with several and none in front, the person says which.
  const online = computers.filter((computer) => computer.online);
  const here = online.find(({ id }) => id === chosen?.environmentId);
  const hosts = here ? [here] : online;

  async function startSpace() {
    const [only, ...others] = hosts;
    if (!only) return;
    if (others.length === 0) return newSpace.create(only);
    const outcome = await chooseHost.present();
    const host = outcome.status === "confirmed" && hosts.find(({ id }) => id === outcome.value);
    if (host) newSpace.create(host);
  }

  const { front, opening } = useStore(terminalsSpaceStore, (state) => state);
  const kind = useStore(computerSpacesStore, (state) => (front ? state[front]?.kind : undefined));
  const computer = computers.find(({ id }) => id === front);
  const asks =
    live && opening && computer !== undefined && computer.id !== inPage && !!accessNote(kind);
  const { present, cancel } = access;
  useEffect(() => {
    if (!asks) return undefined;
    void present().then(() => terminalsSpaceStore.setState({ opening: false }));
    return cancel;
  }, [asks, present, cancel]);

  const wide = useSplitLayout().split;
  const insets = useSafeAreaInsets();
  const list = (
    <SpacesSheetBody
      service={service}
      groups={groups}
      loading={loading}
      note={note}
      chosen={chosen?.key}
      creating={newSpace.creating}
      onChoose={(key, environmentId) => {
        chooseSpace(key, environmentId);
        spaces.cancel();
      }}
      onAccess={(id) => spaces.confirm(() => showComputer(id))}
      onRetry={onRetry}
      onNewSpace={hosts.length > 0 ? () => spaces.confirm(() => void startSpace()) : undefined}
      onAddComputer={() => spaces.confirm(() => void addComputer.present())}
      onSettings={() => spaces.confirm(onSettings)}
      hanging={wide}
    />
  );
  return (
    <>
      {wide ? (
        <PopoverSheet
          controller={spaces}
          left={insets.left + 12}
          top={insets.top + BAR}
          width={352}
          testID="terminals-spaces"
        >
          {list}
        </PopoverSheet>
      ) : (
        <Sheet controller={spaces} testID="terminals-spaces">
          {list}
        </Sheet>
      )}
      <AddComputerSheet
        controller={addComputer}
        accountName={accountName}
        onConfirmDevice={onConfirmDevice}
      />
      <Sheet controller={chooseHost} testID="new-space-computer-sheet">
        <ChoiceSheet
          title="New Space on"
          options={hosts.map(({ id, name }) => ({ value: id, label: name }))}
          testID="new-space-computer"
          onSelect={chooseHost.confirm}
        />
      </Sheet>
      <Sheet controller={access} testID="computer-access-sheet">
        {computer && (
          <>
            <SheetHeader title={computer.name} close />
            <ComputerAccessBody
              key={computer.id}
              service={service}
              computer={computer}
              active={live}
              networkEpoch={networkEpoch}
            />
          </>
        )}
      </Sheet>
    </>
  );
}
