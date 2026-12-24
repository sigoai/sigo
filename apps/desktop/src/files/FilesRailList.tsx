import {
  type Accessor,
  cleanup,
  computed,
  effect,
  type KeyEvent,
  type ListRef,
  type Point,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import type { FilePeekSliceVm, FilesRailSliceVm } from "sigo-native";

import { List } from "../ui/index.ts";
import {
  createRowFinder,
  readFileKey,
  type FileRow,
  FILES_LIST_KEYS,
  listedRows,
} from "./files-keyboard.ts";
import { type FilesNavigation, goToRow, moveSelection, peekFile } from "./files-navigation.ts";
import { FilesChangeRow, FilesTreeRow } from "./FilesRailRows.tsx";
import { setListKeyboard } from "./list-keyboard.ts";

const SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6] as const;
const TREE_ROW_HEIGHT = 28;
const CHANGE_ROW_HEIGHT = 45;
const CHANGES_SUMMARY_HEIGHT = 28;

export type FileRowKind = "file" | "directory" | "gone";

export interface FilesRailListProps {
  readonly slice: Accessor<FilesRailSliceVm>;
  readonly peek?: Accessor<FilePeekSliceVm>;
  readonly navigation: FilesNavigation;
  readonly onOpenAsPane: (path: string) => void;
  readonly onCopyPath: (path: string) => void;
  readonly onOpenFilter: () => void;
  readonly onCloseFilter: () => void;
  readonly onRowMenu: (path: string, kind: FileRowKind, at: Point | undefined) => void;
  readonly ref: (list: ViewRef) => void;
}

function Skeleton(props: { readonly testID: string; readonly label: string }) {
  return (
    <View
      testID={props.testID}
      role="status"
      accessibilityLabel={props.label}
      class="flex-1 flex-col gap-2 px-3 pt-2"
    >
      <Each of={SKELETON_ROWS} key={(idx) => `skel-${idx}`}>
        {(idx) => (
          <View
            class="h-[14px] rounded-(--radius-row) bg-fill-regular"
            style={{ width: idx() % 2 === 0 ? "72%" : "54%" }}
          />
        )}
      </Each>
    </View>
  );
}

/** Why the Changes list has no rows, `null` while it has some or is still loading. */
function emptyChanges(slice: FilesRailSliceVm): { title: string; detail: string } | null {
  if (slice.changesState === "notGit") {
    return {
      title: "Not a Git repository",
      detail: "Changes are compared with the last commit, and this folder has none.",
    };
  }
  if (slice.changesState === "unavailable") {
    return {
      title: "Could not read the changes",
      detail: "Git did not answer. The list comes back with the next change in this folder.",
    };
  }
  if (slice.changesState === "ready" && slice.changes.length === 0) {
    return {
      title: "No working-tree changes",
      detail: `What you or an agent changes in ${slice.rootName || "this folder"} is listed here until it is committed.`,
    };
  }
  return null;
}

/** The tree and the changed files (`DeskFiles.dc.html`): one Tab stop with the selection inside. */
export function FilesRailList(props: FilesRailListProps) {
  const isChanges = computed(() => props.slice().activeTab === "changes");
  const selectedPath = computed(() => props.slice().selectedPath);
  const empty = computed(() => {
    const slice = props.slice();
    // The error or offline notice above the list already says why there is nothing to show.
    if (slice.changes.length === 0 && (slice.error !== null || slice.offline)) return null;
    return emptyChanges(slice);
  });
  const shown = computed(() => {
    const slice = props.slice();
    if (!isChanges()) return slice.loading && slice.entries.length === 0 ? "treeLoading" : "tree";
    if (slice.changesState === "loading" && slice.error === null && !slice.offline) {
      return "changesLoading";
    }
    return empty() ? "changesEmpty" : "changes";
  });

  const box = signal<ViewRef | undefined>(undefined);
  const selectedView = signal<ViewRef | null>(null);
  const rowsView = signal<ListRef | undefined>(undefined);
  const height = signal(0);
  let mounted = true;
  const findRow = createRowFinder();

  const takeKeyboard = () => {
    if (mounted) box()?.focus();
    return mounted;
  };
  cleanup(() => {
    mounted = false;
    setListKeyboard(null);
  });

  const selectedRow = (): FileRow | undefined => {
    const { selectedPath: path } = props.slice();
    return listedRows(props.slice()).find((row) => row.path === path);
  };

  /** Scrolls only as far as the selected row needs. */
  const revealSelected = async () => {
    const list = rowsView();
    const slice = props.slice();
    const index = listedRows(slice).findIndex((row) => row.path === slice.selectedPath);
    if (!list || index < 0) return;
    const top = await list.measureScrollPosition();
    if (!top || !mounted || list !== rowsView()) return;
    const changes = isChanges();
    const rowHeight = changes ? CHANGE_ROW_HEIGHT : TREE_ROW_HEIGHT;
    const viewHeight = height() - (changes ? CHANGES_SUMMARY_HEIGHT : 0);
    const rowTop = (index - top.index) * rowHeight - top.offset;
    if (rowTop < 0) list.scrollToIndex({ index, animated: false });
    else if (rowTop + rowHeight > viewHeight) {
      list.scrollToIndex({ index, animated: false, viewPosition: 1 });
    }
  };
  effect(() => {
    if (selectedPath() !== null) void untracked(revealSelected);
  });

  const peekOpen = () => props.peek?.().open === true;

  const openRowMenu = async (row: FileRow) => {
    const kind = row.isDirectory ? "directory" : null;
    const change = props.slice().changes.find((entry) => entry.path === row.path);
    const gone = isChanges() && change?.status === "D";
    const place = (await selectedView()?.measure()) ?? (await box()?.measure());
    props.onRowMenu(
      row.path,
      kind ?? (gone ? "gone" : "file"),
      place
        ? { x: place.pagePosition.x + 24, y: place.pagePosition.y + TREE_ROW_HEIGHT }
        : undefined,
    );
  };

  const handleKeyDown = (event: KeyEvent) => {
    const key = readFileKey(event);
    if (!key) return;
    const slice = props.slice();
    const go = props.navigation;
    switch (key.kind) {
      case "move":
        moveSelection(slice, key.to, peekOpen(), go);
        return;
      case "find": {
        const found = findRow(listedRows(slice), slice.selectedPath, key.text, event.timestamp);
        if (found) goToRow(slice, found, peekOpen(), go);
        return;
      }
      case "filter":
        props.onOpenFilter();
        return;
      case "escape":
        if (peekOpen()) go.closePeek();
        else if (slice.filterOpen) props.onCloseFilter();
        return;
      case "copyPath":
      case "rowMenu":
      case "openAsPane":
      case "togglePeek":
        break;
    }
    const row = selectedRow();
    if (!row) return;
    if (key.kind === "copyPath") props.onCopyPath(row.path);
    else if (key.kind === "rowMenu") void openRowMenu(row);
    else if (row.isDirectory) go.toggleDir(row.path);
    else if (key.kind === "togglePeek" && peekOpen() && props.peek?.().path === row.path) {
      go.closePeek();
    } else if (key.kind === "openAsPane" && row.canOpenAsPane) {
      if (slice.offline) go.refuseOffline?.(row.path);
      else props.onOpenAsPane(row.path);
    } else peekFile(slice, row.path, go);
  };

  const label = () =>
    isChanges() ? "Changed files" : `${props.slice().rootName || "Folder"} files`;

  return (
    <View
      ref={(view: ViewRef) => {
        box.set(view);
        props.ref(view);
      }}
      testID="files-list"
      role={isChanges() ? "listbox" : "tree"}
      accessibilityLabel={label()}
      accessibilityActiveDescendant={selectedRow() ? selectedView() : null}
      focusable
      captureKeys={FILES_LIST_KEYS}
      class="flex-1 flex-col overflow-hidden rounded-(--radius-inner) outline-none focus-visible:outline-2 focus-visible:outline-line-focus"
      onFocus={() => setListKeyboard(takeKeyboard)}
      onBlur={() => setListKeyboard(null)}
      onKeyDown={handleKeyDown}
      onLayout={(event) => height.set(event.bounds.size.height)}
    >
      {/* `If` keeps the list, and where it is scrolled to, while the rows change. */}
      <If when={shown() === "treeLoading"}>
        <Skeleton testID="files-loading-skeleton" label="Loading files" />
      </If>
      <If when={shown() === "tree"}>
        <List
          ref={(list) => rowsView.set(list)}
          testID="files-tree-list"
          each={props.slice().entries}
          keyExtractor={(item) => item?.path ?? ""}
          estimatedItemSize={TREE_ROW_HEIGHT}
          class="flex-1 pl-1 pt-0.5"
        >
          {(item) => (
            <If when={item()}>
              {(row) => (
                <FilesTreeRow
                  item={row()}
                  selected={selectedPath() === row().path}
                  onSelectedView={(view) => selectedView.set(view)}
                  onPress={() => {
                    const { path, isDirectory } = row();
                    props.navigation.selectPath(path);
                    if (isDirectory) {
                      props.navigation.toggleDir(path);
                      takeKeyboard();
                    } else {
                      peekFile(props.slice(), path, props.navigation);
                    }
                  }}
                  onContextMenu={(point) => {
                    const { path, isDirectory } = row();
                    props.navigation.selectPath(path);
                    props.onRowMenu(path, isDirectory ? "directory" : "file", point);
                  }}
                />
              )}
            </If>
          )}
        </List>
      </If>
      <If when={shown() === "changesLoading"}>
        <Skeleton testID="files-changes-loading" label="Loading changes" />
      </If>
      <If when={shown() === "changesEmpty" ? empty() : null}>
        {(why) => (
          <View
            testID="files-changes-empty"
            role="status"
            accessibilityLabel={why().title}
            class="px-3 py-6 flex-col gap-0.5"
          >
            <Text class="text-(--text-body-sm) font-semibold text-fg select-none">
              {why().title}
            </Text>
            <Text class="text-(--text-body-sm) text-fg-muted select-none">{why().detail}</Text>
          </View>
        )}
      </If>
      <If when={shown() === "changes"}>
        <View testID="files-changes-view" class="flex-1 flex-col overflow-hidden">
          <View class="h-[28px] shrink-0 px-3 flex-row items-center gap-2">
            <Text class="flex-1 text-(--text-label) text-fg-subtle select-none">
              {`${props.slice().changesFileCount} files · relative to HEAD`}
            </Text>
            <Text class="text-(--text-label) font-mono text-fg-diff-added select-none">
              {`+${props.slice().changesAdded}`}
            </Text>
            <Text class="text-(--text-label) font-mono text-fg-diff-removed select-none">
              {`-${props.slice().changesRemoved}`}
            </Text>
          </View>
          <List
            ref={(list) => rowsView.set(list)}
            testID="files-changes-list"
            each={props.slice().changes}
            keyExtractor={(item) => item?.path ?? ""}
            estimatedItemSize={CHANGE_ROW_HEIGHT}
            class="flex-1 pl-1 pt-0.5"
          >
            {(item) => (
              <If when={item()}>
                {(row) => (
                  <FilesChangeRow
                    item={row()}
                    selected={selectedPath() === row().path}
                    onSelectedView={(view) => selectedView.set(view)}
                    onPress={() => {
                      const { path } = row();
                      props.navigation.selectPath(path);
                      peekFile(props.slice(), path, props.navigation);
                    }}
                    onContextMenu={(point) => {
                      const { path, status } = row();
                      props.navigation.selectPath(path);
                      props.onRowMenu(path, status === "D" ? "gone" : "file", point);
                    }}
                  />
                )}
              </If>
            )}
          </List>
        </View>
      </If>
    </View>
  );
}
