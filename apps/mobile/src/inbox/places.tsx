// Where things are, and what belongs to places. On the phone the list stands behind the first pages (`SideMenu`); on a
// wide screen it hangs from their title. With it come its sheets: a new Space, another computer, and what one computer
// needs before it opens.
import { useStore } from "@sigo/state/react";
import { useEffect, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddComputerSheet } from "../account/add-computer-sheet.tsx";
import { ComputerAccessBody } from "../account/computer-access-body.tsx";
import { spaceKeyOf } from "../account/computer-tree.ts";
import type { Computer } from "../account/use-computers.ts";
import { useNewSpace } from "../account/use-new-space.ts";
import {
  ChoiceSheet,
  PopoverSheet,
  Sheet,
  SheetHeader,
  SideMenu,
  useSheet,
  type SideMenuMethods,
} from "../ui/index.ts";
import { computerSpacesStore } from "./computer-spaces-store.ts";
import { PlacesList } from "./places-list.tsx";
import { accessNote } from "./space-list.ts";
import { chooseSpace, showComputer, terminalsSpaceStore } from "./terminals-space-store.ts";
import type { Terminals } from "./use-terminals.ts";

/** The bar with the title, under which the panel hangs. */
const BAR = 50;

export function Places({
  ref,
  service,
  split,
  locked,
  narrows,
  computers,
  terminals,
  loading,
  live,
  networkEpoch,
  accountName,
  onRetry,
  onConfirmDevice,
  onSettings,
  onAccounts,
  onPlace,
  children,
}: {
  readonly ref: Ref<SideMenuMethods>;
  readonly service: URL;
  readonly split: boolean;
  /** The page in front has no side menu: Search. */
  readonly locked: boolean;
  /** The page in front shows one Space: Terminals. Elsewhere no row is marked. */
  readonly narrows: boolean;
  readonly computers: readonly Computer[];
  readonly terminals: Terminals;
  readonly loading: boolean;
  readonly live: boolean;
  readonly networkEpoch: number;
  readonly accountName: string;
  readonly onRetry: (environmentId?: string) => void;
  readonly onConfirmDevice: () => void;
  readonly onSettings: () => void;
  readonly onAccounts: () => void;
  /** A place was chosen, so Terminals comes to the front. */
  readonly onPlace: () => void;
  readonly children: ReactNode;
}) {
  const { chosen, groups, inPage, oldNote } = terminals;
  const menu = useRef<SideMenuMethods>(null);
  /** The panel answers with what comes next, once it is gone. */
  const panel = useSheet<() => void>();
  const addComputer = useSheet();
  const chooseHost = useSheet<string>();
  const access = useSheet();
  const newSpace = useNewSpace(service, ({ environmentId, ...space }) => {
    chooseSpace(spaceKeyOf(environmentId, space), environmentId);
    onPlace();
  });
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
    live && opening && computer !== undefined && computer.id !== inPage?.id && !!accessNote(kind);
  const { present, cancel } = access;
  useEffect(() => {
    if (!asks) return undefined;
    void present().then(() => terminalsSpaceStore.setState({ opening: false }));
    return cancel;
  }, [asks, present, cancel]);

  const { present: showPanel } = panel;
  useImperativeHandle(ref, () => {
    if (!split) return { open: () => menu.current?.open(), close: () => menu.current?.close() };
    return {
      open: () =>
        void showPanel().then((outcome) => outcome.status === "confirmed" && outcome.value()),
      close: panel.cancel,
    };
  }, [split, showPanel, panel.cancel]);
  /** Goes on with `next` where the list was. */
  function leave(next: () => void) {
    if (split) {
      panel.confirm(next);
      return;
    }
    menu.current?.close();
    next();
  }
  const go = (choose: () => void) =>
    leave(() => {
      choose();
      onPlace();
    });

  const insets = useSafeAreaInsets();
  const list = (
    <PlacesList
      service={service}
      groups={groups}
      loading={loading}
      note={oldNote}
      chosen={narrows ? (chosen?.key ?? "all") : undefined}
      creating={newSpace.creating}
      name={accountName}
      onChoose={(key, environmentId) => go(() => chooseSpace(key, environmentId))}
      onAccess={(id) => go(() => showComputer(id))}
      onRetry={onRetry}
      onNewSpace={hosts.length > 0 ? () => leave(() => void startSpace()) : undefined}
      onAddComputer={() => leave(() => void addComputer.present())}
      onSettings={() => leave(onSettings)}
      onAccounts={() => leave(onAccounts)}
      hanging={split}
    />
  );
  return (
    <>
      {split ? (
        <>
          {children}
          <PopoverSheet
            controller={panel}
            left={insets.left + 12}
            top={insets.top + BAR}
            width={352}
            testID="places-panel"
          >
            {list}
          </PopoverSheet>
        </>
      ) : (
        <SideMenu ref={menu} menu={list} locked={locked} testID="side-menu">
          {children}
        </SideMenu>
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
