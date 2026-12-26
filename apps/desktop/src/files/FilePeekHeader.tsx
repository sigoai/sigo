import { type Accessor, computed, Text, View } from "nsh";
import type { FilePeekSliceVm, FilesRailSliceVm } from "sigo-native";

import { Button, IconButton } from "../ui/index.ts";
import { ChangeCounts } from "./ChangesNotes.tsx";
import { fileViewTabs } from "./file-helpers.ts";
import type { FileViewMode } from "./FileBody.tsx";
import { type FilesNavigation, moveSelection } from "./files-navigation.ts";

export interface FilePeekHeaderProps {
  readonly peek: Accessor<FilePeekSliceVm>;
  /** The rail whose changes the sheet lists, `undefined` in a peek of one file. */
  readonly sheetRail: Accessor<Accessor<FilesRailSliceVm> | undefined>;
  /** No room for the list of files, so the header steps through them. */
  readonly narrow: Accessor<boolean>;
  /** The sheet has no file to name. */
  readonly empty: Accessor<boolean>;
  readonly mode: Accessor<FileViewMode>;
  readonly navigation: FilesNavigation;
  readonly onSetMode: (mode: FileViewMode) => void;
  readonly onOpenAsPane: () => void;
  readonly onMore: () => void;
  readonly onClose: () => void;
}

/** The header of `FilePeek` and of the Changes sheet, which names the file at the top of the view. */
export function FilePeekHeader(props: FilePeekHeaderProps) {
  const change = computed(() =>
    props
      .sheetRail()?.()
      .changes.find((entry) => entry.path === props.peek().path),
  );
  const tabs = computed(() => {
    if (!props.sheetRail()) return fileViewTabs(props.peek());
    const entry = change();
    if (!entry || entry.binary || entry.status === "D") return [];
    return [
      { id: "file" as const, label: "File" },
      { id: "diff" as const, label: "Changes" },
    ];
  });

  return (
    <View testID="file-peek-header" class="h-[56px] shrink-0 flex-row items-center gap-3 pl-5 pr-3">
      <View class="flex-1 flex-col min-w-0">
        {props.empty() ? null : (
          <>
            <View class="flex-row items-center gap-2.5">
              <Text
                testID="file-peek-title"
                style={{ textOverflow: "ellipsis-middle" }}
                class={
                  props.peek().freshness === "deleted" || change()?.status === "D"
                    ? "shrink min-w-0 text-(--text-body) font-semibold text-fg-muted line-through truncate select-none"
                    : "shrink min-w-0 text-(--text-body) font-semibold text-fg truncate select-none"
                }
              >
                {props.peek().name}
              </Text>
              {change() || props.peek().views.hasDiff ? (
                <View testID="file-peek-diff-counts" class="shrink-0">
                  <ChangeCounts
                    added={change()?.added ?? props.peek().added}
                    removed={change()?.removed ?? props.peek().removed}
                  />
                </View>
              ) : null}
            </View>
            {props.sheetRail() || props.peek().dir.length > 0 ? (
              <Text class="text-(--text-label) text-fg-subtle truncate select-none">
                {props.peek().dir || "Folder root"}
              </Text>
            ) : null}
          </>
        )}
      </View>

      <If when={props.narrow() && !props.empty() ? props.sheetRail() : undefined}>
        {(rail) => (
          <View class="shrink-0 flex-row items-center">
            <IconButton
              testID="changes-sheet-previous"
              icon="chevron-up"
              size="sm"
              variant="ghost"
              accessibilityLabel="Previous file"
              onPress={() => moveSelection(rail()(), "previous", true, props.navigation)}
            />
            <Text class="text-(--text-label) text-fg-muted select-none">
              {`${rail()().changes.findIndex((entry) => entry.path === props.peek().path) + 1} of ${rail()().changes.length}`}
            </Text>
            <IconButton
              testID="changes-sheet-next"
              icon="chevron-down"
              size="sm"
              variant="ghost"
              accessibilityLabel="Next file"
              onPress={() => moveSelection(rail()(), "next", true, props.navigation)}
            />
          </View>
        )}
      </If>

      {tabs().length > 0 ? (
        <View
          role="tablist"
          accessibilityLabel="File view"
          class="h-[26px] p-0.5 flex-row items-center gap-0.5 rounded-(--radius-capsule) bg-fill-segment shrink-0"
        >
          <Each of={tabs()} key={(tab) => tab.id}>
            {(tab) => (
              <View
                testID={`file-peek-tab-${tab().id}`}
                role="tab"
                accessibilityLabel={tab().label}
                accessibilityState={{ selected: props.mode() === tab().id }}
                class={
                  props.mode() === tab().id
                    ? "h-[22px] px-2.5 items-center justify-center rounded-(--radius-capsule) bg-fill-segment-on cursor-default select-none"
                    : "h-[22px] px-2.5 items-center justify-center rounded-(--radius-capsule) cursor-default select-none"
                }
                onPress={() => props.onSetMode(tab().id)}
              >
                <Text class="text-(--text-label) font-medium text-fg select-none">
                  {tab().label}
                </Text>
              </View>
            )}
          </Each>
        </View>
      ) : null}

      {props.peek().actions.canPinAsPane &&
      !props.empty() &&
      !(props.sheetRail() && props.narrow()) ? (
        <Button
          testID="file-peek-open-as-pane"
          size="sm"
          variant="secondary"
          accessibilityLabel="Open as pane"
          onPress={props.onOpenAsPane}
        >
          Open as pane
        </Button>
      ) : null}

      {props.empty() ? null : (
        <IconButton
          testID="file-peek-more-actions"
          icon="more-horizontal"
          size="sm"
          variant="ghost"
          accessibilityLabel="More actions"
          onPress={props.onMore}
        />
      )}

      <IconButton
        testID="file-peek-close"
        icon="x"
        size="sm"
        variant="ghost"
        accessibilityLabel="Close peek"
        onPress={props.onClose}
      />
    </View>
  );
}
