import { computed, effect, type Point, signal, Text, View, type ViewRef } from "nsh";
import type { FilesChangeEntrySliceVm, FilesRailEntrySliceVm } from "sigo-native";

import { CutText, CutTooltip, Icon, StatusBadgeDot } from "../ui/index.ts";
import { ChangeCounts } from "./ChangesNotes.tsx";
import { gitStatusLabel, gitStatusToneClass } from "./file-helpers.ts";

/** The name says what happened to the file (`DeskFiles`); the letter beside it is the detail. */
function changeClass(status: string | null | undefined): string | null {
  if (status === "D") return "text-fg-diff-removed line-through";
  return status === "A" ? "text-fg-diff-added" : null;
}

function nameClass(item: FilesRailEntrySliceVm): string {
  if (item.ignored) return "text-fg-subtle";
  return changeClass(item.gitStatus) ?? (item.directory ? "text-fg-muted" : "text-fg");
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
  const hovered = signal(false);
  const nameCut = signal(false);
  return (
    <View
      ref={setView}
      testID={`files-tree-row-${props.item.path}`}
      role="treeitem"
      focusable={false}
      accessibilityLevel={props.item.depth + 1}
      accessibilityState={{
        selected: props.selected,
        ...(props.item.directory && { expanded: props.item.directory.expanded }),
      }}
      accessibilityLabel={
        props.item.directory
          ? `${props.item.name}, folder`
          : `${props.item.name}${markLabel() ? `, ${markLabel()}` : ""}`
      }
      tooltip={<CutTooltip placement="left" cut={nameCut()} text={props.item.path} />}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      class={
        props.selected
          ? "h-[28px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-inner) bg-fill-selected cursor-default select-none"
          : "h-[28px] pr-2 flex-row items-center gap-1.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default select-none"
      }
      style={{ paddingLeft: 8 + props.item.depth * 16 }}
      onPress={props.onPress}
      onContextMenu={(event) => props.onContextMenu(event.pagePosition)}
    >
      {props.item.directory ? (
        <>
          <Icon
            name={props.item.directory?.expanded ? "chevron-down" : "chevron-right"}
            size="xs"
            tone="subtle"
          />
          <Icon
            name={props.item.directory?.expanded ? "folder-open" : "folder"}
            size="sm"
            tone="muted"
          />
        </>
      ) : (
        <>
          <View class="w-[12px] shrink-0" />
          <Icon name="file" size="sm" tone="muted" />
        </>
      )}
      <CutText
        text={props.item.name}
        class={`flex-1 text-(--text-body-sm) truncate select-none ${nameClass(props.item)}`}
        hovered={hovered()}
        onCut={(cut) => nameCut.set(cut)}
      />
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

/** Height of a `FilesChangeRow` with the space below it. */
export const CHANGE_ROW_HEIGHT = 45;

export interface FilesChangeRowProps {
  readonly item: FilesChangeEntrySliceVm;
  readonly selected: boolean;
  /** The Changes sheet lists the same files beside the rail. */
  readonly testIDPrefix?: string;
  readonly onSelectedView?: (view: ViewRef) => void;
  readonly onPress: () => void;
  readonly onContextMenu?: (point: Point) => void;
}

/**
 * A changed file. What tells two of them apart is at the end of a name as often as at its start, so
 * a long one is cut in the middle and its folder at the start (decision 0195).
 */
export function FilesChangeRow(props: FilesChangeRowProps) {
  const setView = useSelectedView(props);
  const hovered = signal(false);
  const nameCut = signal(false);
  const folderCut = signal(false);
  return (
    <View
      ref={setView}
      testID={`${props.testIDPrefix ?? "files-change-row"}-${props.item.path}`}
      role="option"
      focusable={false}
      accessibilityState={{ selected: props.selected }}
      accessibilityLabel={`${props.item.name}, ${props.item.dir || "root"}, +${props.item.added} -${props.item.removed}`}
      // Beside the list, where it covers no other file.
      tooltip={
        <CutTooltip placement="left" cut={nameCut() || folderCut()} text={props.item.path} />
      }
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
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
          <CutText
            text={props.item.name}
            class={`shrink min-w-0 text-(--text-body-sm) truncate select-none ${props.selected ? "font-medium" : ""} ${changeClass(props.item.status) ?? "text-fg"}`}
            style={{ textOverflow: "ellipsis-middle" }}
            hovered={hovered()}
            onCut={(cut) => nameCut.set(cut)}
          />
          {props.item.liveAgent ? <StatusBadgeDot tone="active" knockoutSurface="none" /> : null}
        </View>
        <CutText
          text={props.item.dir || "Folder root"}
          class="text-(--text-label) leading-[16px] text-fg-subtle truncate select-none"
          style={{ textOverflow: "ellipsis-start" }}
          hovered={hovered()}
          onCut={(cut) => folderCut.set(cut)}
        />
      </View>
      {props.item.binary ? null : (
        <ChangeCounts
          testID={`files-change-counts-${props.item.path}`}
          added={props.item.added}
          removed={props.item.removed}
        />
      )}
    </View>
  );
}
