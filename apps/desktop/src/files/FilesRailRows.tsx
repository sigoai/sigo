import { type Point, Text, View, type ViewRef } from "nsh";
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

export interface RenderTreeRowOptions {
  readonly item: FilesRailEntrySliceVm;
  readonly selected: boolean;
  /** The view of the selected row, which the list names as its active one. */
  readonly onSelectedView: (view: ViewRef) => void;
  readonly onPress: () => void;
  readonly onContextMenu: (point: Point) => void;
}

export function renderFilesTreeRow(opts: RenderTreeRowOptions) {
  const { item, selected } = opts;
  const indentPx = 8 + item.depth * 16;
  const markLabel = gitStatusLabel(item.gitStatus);
  return (
    <View
      {...(selected && { ref: opts.onSelectedView })}
      testID={`files-tree-row-${item.path}`}
      role="treeitem"
      focusable={false}
      accessibilityLevel={item.depth + 1}
      accessibilityState={{
        selected,
        ...(item.isDirectory && { expanded: item.expanded }),
      }}
      accessibilityLabel={
        item.isDirectory
          ? `${item.name}, folder`
          : `${item.name}${markLabel ? `, ${markLabel}` : ""}`
      }
      class={
        selected
          ? "h-[28px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-inner) bg-fill-selected cursor-default select-none"
          : "h-[28px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default select-none"
      }
      style={{ paddingLeft: indentPx }}
      onPress={opts.onPress}
      onContextMenu={(event) => opts.onContextMenu(event.pagePosition)}
    >
      {item.isDirectory ? (
        <>
          <Icon name={item.expanded ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />
          <Icon name={item.expanded ? "folder-open" : "folder"} size="sm" tone="muted" />
        </>
      ) : (
        <>
          <View class="w-[12px] shrink-0" />
          <Icon name="file" size="sm" tone="muted" />
        </>
      )}
      <Text class={`flex-1 text-(--text-body-sm) truncate select-none ${nameClass(item)}`}>
        {item.name}
      </Text>
      {item.liveAgent ? <StatusBadgeDot tone="active" knockoutSurface="none" /> : null}
      {item.gitStatus ? (
        <Text
          accessibilityLabel={markLabel}
          class={`text-(--text-label) font-mono font-medium shrink-0 select-none ${gitStatusToneClass(item.gitStatus)}`}
        >
          {item.gitStatus}
        </Text>
      ) : item.containsChanges ? (
        <View
          accessibilityLabel="Contains changes"
          class="w-[5px] h-[5px] rounded-full bg-fg-subtle shrink-0"
        />
      ) : null}
    </View>
  );
}

export interface RenderChangeRowOptions {
  readonly item: FilesChangeEntrySliceVm;
  readonly selected: boolean;
  readonly onSelectedView: (view: ViewRef) => void;
  readonly onPress: () => void;
  readonly onContextMenu: (point: Point) => void;
}

export function renderFilesChangeRow(opts: RenderChangeRowOptions) {
  const { item, selected } = opts;
  return (
    <View
      {...(selected && { ref: opts.onSelectedView })}
      testID={`files-change-row-${item.path}`}
      role="option"
      focusable={false}
      accessibilityState={{ selected }}
      accessibilityLabel={`${item.name}, ${item.dir || "root"}, +${item.added} -${item.removed}`}
      class={
        selected
          ? "h-[44px] mb-px shrink-0 px-2 flex-row items-center gap-2 rounded-(--radius-inner) bg-fill-selected cursor-default select-none"
          : "h-[44px] mb-px shrink-0 px-2 flex-row items-center gap-2 rounded-(--radius-inner) hover:bg-fill-hover cursor-default select-none"
      }
      onPress={opts.onPress}
      onContextMenu={(event) => opts.onContextMenu(event.pagePosition)}
    >
      <View class="flex-1 flex-col min-w-0">
        <View class="flex-row items-center gap-1.5">
          <Text
            class={`text-(--text-body-sm) truncate select-none ${selected ? "font-medium" : ""} ${changeClass(item.status) ?? "text-fg"}`}
          >
            {item.name}
          </Text>
          {item.liveAgent ? <StatusBadgeDot tone="active" knockoutSurface="none" /> : null}
        </View>
        <Text class="text-(--text-label) leading-[16px] text-fg-subtle truncate select-none">
          {item.dir || "Folder root"}
        </Text>
      </View>
      {item.binary ? null : (
        <>
          <Text class="text-(--text-label) font-mono text-fg-diff-added shrink-0 select-none">
            {`+${item.added}`}
          </Text>
          <Text class="text-(--text-label) font-mono text-fg-diff-removed shrink-0 select-none">
            {`−${item.removed}`}
          </Text>
        </>
      )}
    </View>
  );
}
