import { computed, effect, type Point, signal, Text, View, type ViewRef } from "nsh";
import type { FilesChangeEntrySliceVm, FilesRailEntrySliceVm } from "sigo-native";

import { Icon, StatusBadgeDot } from "../ui/index.ts";
import { gitStatusLabel, gitStatusToneClass } from "./file-helpers.ts";

/** The name says what happened to the file (`DeskFiles`); the letter beside it is the detail. */
function changeClass(status: string | null | undefined): string | null {
  if (status === "D") return "text-fg-diff-removed line-through";
  return status === "A" ? "text-fg-diff-added" : null;
}

function nameClass(item: FilesRailEntrySliceVm): string {
  if (item.ignored) return "text-fg-subtle";
  return changeClass(item.gitStatus) ?? (item.isDirectory ? "text-fg-muted" : "text-fg");
}

/** The list keeps a cell for another file, so the cell tells its view whenever it is the chosen one. */
function useSelectedView(props: {
  readonly selected: boolean;
  readonly onSelectedView?: (view: ViewRef) => void;
}) {
  const view = signal<ViewRef | undefined>(undefined);
  effect(() => {
    const shown = view();
    if (props.selected && shown) props.onSelectedView?.(shown);
  });
  return (mounted: ViewRef) => view.set(mounted);
}

export interface FilesTreeRowProps {
  readonly item: FilesRailEntrySliceVm;
  readonly selected: boolean;
  /** The view of the selected row, which the list names as its active one. */
  readonly onSelectedView: (view: ViewRef) => void;
  readonly onPress: () => void;
  readonly onContextMenu: (point: Point) => void;
}

/** A file or folder. Every read goes through `props`, because the list gives a cell other files. */
export function FilesTreeRow(props: FilesTreeRowProps) {
  const markLabel = computed(() => gitStatusLabel(props.item.gitStatus));
  const setView = useSelectedView(props);
  return (
    <View
      ref={setView}
      testID={`files-tree-row-${props.item.path}`}
      role="treeitem"
      focusable={false}
      accessibilityLevel={props.item.depth + 1}
      accessibilityState={{
        selected: props.selected,
        ...(props.item.isDirectory && { expanded: props.item.expanded }),
      }}
      accessibilityLabel={
        props.item.isDirectory
          ? `${props.item.name}, folder`
          : `${props.item.name}${markLabel() ? `, ${markLabel()}` : ""}`
      }
      class={
        props.selected
          ? "h-[28px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-inner) bg-fill-selected cursor-default select-none"
          : "h-[28px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default select-none"
      }
      style={{ paddingLeft: 8 + props.item.depth * 16 }}
      onPress={props.onPress}
      onContextMenu={(event) => props.onContextMenu(event.pagePosition)}
    >
      {props.item.isDirectory ? (
        <>
          <Icon
            name={props.item.expanded ? "chevron-down" : "chevron-right"}
            size="xs"
            tone="subtle"
          />
          <Icon name={props.item.expanded ? "folder-open" : "folder"} size="sm" tone="muted" />
        </>
      ) : (
        <>
          <View class="w-[12px] shrink-0" />
          <Icon name="file" size="sm" tone="muted" />
        </>
      )}
      <Text class={`flex-1 text-(--text-body-sm) truncate select-none ${nameClass(props.item)}`}>
        {props.item.name}
      </Text>
      {props.item.liveAgent ? <StatusBadgeDot tone="active" knockoutSurface="none" /> : null}
      {props.item.gitStatus ? (
        <Text
          accessibilityLabel={markLabel()}
          class={`text-(--text-label) font-mono font-medium shrink-0 select-none ${gitStatusToneClass(props.item.gitStatus)}`}
        >
          {props.item.gitStatus}
        </Text>
      ) : props.item.containsChanges ? (
        <View
          accessibilityLabel="Contains changes"
          class="w-[5px] h-[5px] rounded-full bg-fg-subtle shrink-0"
        />
      ) : null}
    </View>
  );
}

export interface FilesChangeRowProps {
  readonly item: FilesChangeEntrySliceVm;
  readonly selected: boolean;
  /** The Changes sheet lists the same files beside the rail. */
  readonly testIDPrefix?: string;
  readonly onSelectedView?: (view: ViewRef) => void;
  readonly onPress: () => void;
  readonly onContextMenu?: (point: Point) => void;
}

export function FilesChangeRow(props: FilesChangeRowProps) {
  const setView = useSelectedView(props);
  return (
    <View
      ref={setView}
      testID={`${props.testIDPrefix ?? "files-change-row"}-${props.item.path}`}
      role="option"
      focusable={false}
      accessibilityState={{ selected: props.selected }}
      accessibilityLabel={`${props.item.name}, ${props.item.dir || "root"}, +${props.item.added} -${props.item.removed}`}
      class={
        props.selected
          ? "h-[44px] mb-px shrink-0 px-2 flex-row items-center gap-2 rounded-(--radius-inner) bg-fill-selected cursor-default select-none"
          : "h-[44px] mb-px shrink-0 px-2 flex-row items-center gap-2 rounded-(--radius-inner) hover:bg-fill-hover cursor-default select-none"
      }
      onPress={props.onPress}
      onContextMenu={(event) => props.onContextMenu?.(event.pagePosition)}
    >
      <View class="flex-1 flex-col min-w-0">
        <View class="flex-row items-center gap-1.5">
          <Text
            class={`text-(--text-body-sm) truncate select-none ${props.selected ? "font-medium" : ""} ${changeClass(props.item.status) ?? "text-fg"}`}
          >
            {props.item.name}
          </Text>
          {props.item.liveAgent ? <StatusBadgeDot tone="active" knockoutSurface="none" /> : null}
        </View>
        <Text class="text-(--text-label) leading-[16px] text-fg-subtle truncate select-none">
          {props.item.dir || "Folder root"}
        </Text>
      </View>
      {props.item.binary ? null : (
        <>
          <Text class="text-(--text-label) font-mono text-fg-diff-added shrink-0 select-none">
            {`+${props.item.added}`}
          </Text>
          <Text class="text-(--text-label) font-mono text-fg-diff-removed shrink-0 select-none">
            {`−${props.item.removed}`}
          </Text>
        </>
      )}
    </View>
  );
}
