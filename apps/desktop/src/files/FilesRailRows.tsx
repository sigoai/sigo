import { type Point, Text, View } from "nsh";
import type { FilesChangeEntrySliceVm, FilesRailEntrySliceVm } from "sigo-native";

import { Icon, StatusBadgeDot } from "../ui/index.ts";
import { gitStatusLabel, gitStatusToneClass } from "./file-helpers.ts";

export interface RenderTreeRowOptions {
  readonly item: FilesRailEntrySliceVm;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly onContextMenu: (point: Point) => void;
}

export function renderFilesTreeRow(opts: RenderTreeRowOptions) {
  const { item, selected } = opts;
  const indentPx = 8 + item.depth * 14;
  const markLabel = gitStatusLabel(item.gitStatus);
  return (
    <View
      testID={`files-tree-row-${item.path}`}
      role="button"
      accessibilityLabel={
        item.isDirectory
          ? `${item.name}, folder${item.expanded ? ", expanded" : ", collapsed"}`
          : `${item.name}${markLabel ? `, ${markLabel}` : ""}`
      }
      class={
        selected
          ? "h-[26px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-row) bg-fill-selected cursor-default select-none"
          : "h-[26px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-row) hover:bg-fill-hover cursor-default select-none"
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
      <Text
        class={
          item.ignored
            ? "flex-1 text-(--text-body-sm) text-fg-subtle truncate select-none"
            : "flex-1 text-(--text-body-sm) text-fg truncate select-none"
        }
      >
        {item.name}
      </Text>
      {item.liveAgent ? <StatusBadgeDot tone="active" knockoutSurface="ground" /> : null}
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
  readonly onPress: () => void;
  readonly onContextMenu: (point: Point) => void;
}

export function renderFilesChangeRow(opts: RenderChangeRowOptions) {
  const { item, selected } = opts;
  return (
    <View
      testID={`files-change-row-${item.path}`}
      role="button"
      accessibilityLabel={`${item.name}, ${item.dir || "root"}, +${item.added} -${item.removed}`}
      class={
        selected
          ? "px-2.5 py-1.5 flex-row items-center gap-2 rounded-(--radius-row) bg-fill-selected cursor-default select-none"
          : "px-2.5 py-1.5 flex-row items-center gap-2 rounded-(--radius-row) hover:bg-fill-hover cursor-default select-none"
      }
      onPress={opts.onPress}
      onContextMenu={(event) => opts.onContextMenu(event.pagePosition)}
    >
      <View class="flex-1 flex-col min-w-0">
        <View class="flex-row items-center gap-1.5">
          <Text class="text-(--text-body-sm) font-medium text-fg truncate select-none">
            {item.name}
          </Text>
          {item.liveAgent ? <StatusBadgeDot tone="active" knockoutSurface="ground" /> : null}
        </View>
        {item.dir.length > 0 ? (
          <Text class="text-(--text-label) text-fg-subtle truncate select-none">{item.dir}</Text>
        ) : null}
      </View>
      {item.added > 0 ? (
        <Text class="text-(--text-label) font-mono text-fg-diff-added shrink-0 select-none">
          {`+${item.added}`}
        </Text>
      ) : null}
      {item.removed > 0 ? (
        <Text class="text-(--text-label) font-mono text-fg-diff-removed shrink-0 select-none">
          {`-${item.removed}`}
        </Text>
      ) : null}
    </View>
  );
}
