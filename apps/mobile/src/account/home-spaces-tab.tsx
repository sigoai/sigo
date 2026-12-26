// Phone Spaces tab: the page with its filter, what `+` offers, and the in-tab back action.
import { useStore } from "@sigo/state/react";
import type { ComponentProps, ReactNode } from "react";

import type { PageHeaderItem } from "../page-header/page-header.ts";
import { ChoiceSheet, Sheet, useSheet } from "../ui/index.ts";
import { AddComputerSheet } from "./add-computer-sheet.tsx";
import type { OpenedSpaceTarget } from "./space-target.ts";
import { shownComputer, spacesFilterMenu, spacesFilterStore } from "./spaces-filter.ts";
import { SpacesPage } from "./spaces-page.tsx";
import type { Computer } from "./use-computers.ts";
import { useNewSpace } from "./use-new-space.ts";

type PageProps = ComponentProps<typeof SpacesPage>;

const NO_COMPUTERS: readonly Computer[] = [];

export function HomeSpacesTab({
  service,
  computers = NO_COMPUTERS,
  inboxes,
  indexedSpaces,
  accountName,
  onConfirmDevice,
  openSpace,
  openTerminal,
  onOpenComputer,
  spacesBack,
  spacesNode,
}: {
  readonly service: URL;
  readonly computers: readonly Computer[] | undefined;
  readonly inboxes: PageProps["inboxes"];
  readonly indexedSpaces: PageProps["indexedSpaces"];
  readonly accountName: string;
  readonly onConfirmDevice: () => void;
  readonly openSpace: (target: OpenedSpaceTarget) => void;
  readonly openTerminal: PageProps["onOpenTerminal"];
  readonly onOpenComputer: PageProps["onOpenComputer"];
  readonly spacesBack: PageProps["back"];
  readonly spacesNode: ReactNode;
}) {
  const addComputer = useSheet();
  const chooseComputer = useSheet<string>();
  const newSpace = useNewSpace(service, openSpace);
  const filter = useStore(spacesFilterStore, (value) => value);
  const shown = shownComputer(filter, computers);
  // A new Space goes to the computer that is shown; with several there, the person says which.
  const hosts = (shown ? [shown] : computers).filter(({ online }) => online);

  async function startSpace() {
    const [only, ...others] = hosts;
    if (!only) return;
    if (others.length === 0) {
      newSpace.create(only);
      return;
    }
    const outcome = await chooseComputer.present();
    if (outcome.status !== "confirmed") return;
    const chosen = hosts.find(({ id }) => id === outcome.value);
    if (chosen) newSpace.create(chosen);
  }

  const filterMenu = spacesFilterMenu(filter, computers);
  const actions: readonly PageHeaderItem[] = [
    ...(filterMenu ? [filterMenu] : []),
    {
      kind: "menu",
      icon: "add",
      accessibilityLabel: "Add",
      testID: "spaces-add",
      disabled: newSpace.creating,
      actions: [
        {
          title: "New Space",
          icon: "folder-open-outline",
          disabled: hosts.length === 0,
          onPress: () => void startSpace(),
          testID: "spaces-add-space",
        },
        {
          title: "Add computer",
          icon: "laptop-outline",
          onPress: () => void addComputer.present(),
          testID: "spaces-add-computer",
        },
      ],
    },
  ];

  return (
    <SpacesPage
      inboxes={inboxes}
      indexedSpaces={indexedSpaces}
      // While a device code is confirmed, the page is that step.
      actions={spacesBack ? [] : actions}
      onOpenSpace={openSpace}
      onOpenTerminal={openTerminal}
      onOpenComputer={onOpenComputer}
      back={spacesBack}
    >
      {spacesNode}
      <AddComputerSheet
        controller={addComputer}
        accountName={accountName}
        onConfirmDevice={onConfirmDevice}
      />
      <Sheet controller={chooseComputer} testID="new-space-computer-sheet">
        <ChoiceSheet
          title="New Space on"
          options={hosts.map(({ id, name }) => ({ value: id, label: name }))}
          testID="new-space-computer"
          onSelect={chooseComputer.confirm}
        />
      </Sheet>
    </SpacesPage>
  );
}
