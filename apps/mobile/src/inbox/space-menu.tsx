// The `…` beside `+` while one Space is in front (board PhoneTerminals `spaceMenu`): its changed files, its name, and
// closing it.
import { MAX_LAYOUT_NAME_LENGTH, nodeTerminals } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Alert, View } from "react-native";

import { closeSpace, renameSpace } from "../account/space-actions.ts";
import { layoutSpace } from "../account/space-views.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { PageHeaderMenu, PageHeaderMenuAction } from "../page-header/page-header.ts";
import { useTerminalChanges } from "../terminal-changes.tsx";
import { Input, Sheet, SheetHeader, useSheet, type SheetController } from "../ui/index.ts";
import { computerSpacesStore } from "./computer-spaces-store.ts";
import type { AccountSpace } from "./space-list.ts";
import { chooseSpace } from "./terminals-space-store.ts";

const agents = (count: number) => `${count} ${count === 1 ? "agent" : "agents"}`;

/** What closing ends, as the desktop says it (decision 0184). */
export function closeQuestion(working: number, waiting: number): string {
  const does = [
    working > 0 && `${agents(working)} ${working === 1 ? "is" : "are"} still working`,
    waiting > 0 && `${agents(waiting)} ${waiting === 1 ? "waits" : "wait"} for you`,
  ].filter(Boolean);
  if (does.length === 0) return "What runs in it ends. Your files stay.";
  return `${does.join(" and ")}. Closing ends ${working + waiting === 1 ? "it" : "them"}.`;
}

export function useSpaceMenu({
  service,
  space,
  live,
  working,
  waiting,
  onOpenChanges,
}: {
  readonly service: URL;
  /** The Space in front, when there is one. */
  readonly space: AccountSpace | undefined;
  /** Its computer answers and the page is on the screen. */
  readonly live: boolean;
  readonly working: number;
  readonly waiting: number;
  readonly onOpenChanges: (reference: TerminalReference, title: string) => void;
}): { readonly item: PageHeaderMenu | undefined; readonly sheet: ReactNode } {
  const queryClient = useQueryClient();
  const rename = useSheet<string>();
  const { environmentId = "", name = "" } = space ?? {};
  const { coreId = "", spaceId = "", repository } = space?.space ?? {};
  const read = useStore(computerSpacesStore, (state) => state[environmentId]);
  const at = read?.directory?.cores.findIndex((core) => core.coreId === coreId) ?? -1;
  const terminalId = layoutSpace(read?.layouts[at], spaceId)
    ?.tabs.map(({ root }) => nodeTerminals(root)[0])
    .find(Boolean);
  // The changes are followed through one terminal, and `useTerminalChanges` starts again for another object.
  const reference = useMemo(
    () => ({ environmentId, coreId, terminalId: terminalId ?? "" }),
    [environmentId, coreId, terminalId],
  );
  const changed = repository !== undefined && terminalId !== undefined;
  const connection = relayConnectionFor(service, environmentId);
  const { snapshot } = useTerminalChanges(connection, reference, undefined, live && changed);
  if (!space) return { item: undefined, sheet: null };

  const files = snapshot?.summary.fileCount;
  const failed = (did: string) =>
    Alert.alert(`Could not ${did} ${name}`, "Check the connection to its computer and try again.");
  const actions: PageHeaderMenuAction[] = [
    ...(changed
      ? [
          {
            title: "Changes",
            ...(files !== undefined && { subtitle: files === 1 ? "1 file" : `${files} files` }),
            icon: "git-compare-outline" as const,
            disabled: !live,
            onPress: () => onOpenChanges(reference, name),
            testID: "space-menu-changes",
          },
        ]
      : []),
    {
      title: "Rename…",
      icon: "pencil",
      disabled: !live,
      onPress: () => void rename.present(),
      testID: "space-menu-rename",
    },
    {
      title: "Close Space…",
      icon: "close",
      disabled: !live,
      onPress: () =>
        Alert.alert(`Close ${name}?`, closeQuestion(working, waiting), [
          { text: "Cancel", style: "cancel" },
          {
            text: "Close Space",
            style: "destructive",
            onPress: () =>
              void closeSpace(connection, queryClient, { coreId, spaceId }).then(
                () => chooseSpace(),
                () => failed("close"),
              ),
          },
        ]),
      testID: "space-menu-close",
    },
  ];
  return {
    item: {
      kind: "menu",
      glass: false,
      icon: "ellipsis-horizontal",
      accessibilityLabel: `More for ${name}`,
      actions,
      testID: "space-menu",
    },
    sheet: (
      <RenameSheet
        controller={rename}
        name={name}
        onSave={(next) =>
          void renameSpace(connection, queryClient, { coreId, spaceId }, next).catch(() =>
            failed("rename"),
          )
        }
      />
    ),
  };
}

function RenameSheet({
  controller,
  name,
  onSave,
}: {
  readonly controller: SheetController<string>;
  readonly name: string;
  readonly onSave: (name: string) => void;
}) {
  return (
    <Sheet controller={controller} testID="space-rename-sheet">
      <RenameBody
        name={name}
        onSave={(next) => {
          controller.confirm(next);
          if (next !== name) onSave(next);
        }}
      />
    </Sheet>
  );
}

function RenameBody({
  name,
  onSave,
}: {
  readonly name: string;
  readonly onSave: (name: string) => void;
}) {
  const [draft, setDraft] = useState(name);
  const save = () => onSave(draft.trim());
  return (
    <>
      <SheetHeader
        title="Rename Space"
        done={{ label: "Save", onPress: save, testID: "space-rename-save" }}
      />
      <View className="px-[20px] pb-[12px] pt-[8px]">
        <Input
          accessibilityLabel="Name of the Space"
          autoFocus
          selectTextOnFocus
          value={draft}
          maxLength={MAX_LAYOUT_NAME_LENGTH}
          onChangeText={setDraft}
          onSubmitEditing={save}
          returnKeyType="done"
          // Without a name it is called after its folder.
          placeholder="Name of its folder"
          className="min-h-[50px] rounded-[16px] bg-fill-regular px-[16px] text-title text-fg"
          testID="space-rename-field"
        />
      </View>
    </>
  );
}
