import {
  type Accessor,
  computed,
  effect,
  type InputRef,
  type Point,
  signal,
  View,
  type ViewRef,
} from "nsh";
import { type FilePeekSliceVm, type FilesRailSliceVm, SigoFiles } from "sigo-native";

import { copyText, popupMenu } from "../ui/index.ts";
import { buildFileContextMenuItems, type FileContextMenuInput } from "./file-helpers.ts";
import {
  absolutePath,
  type FilesNavigation,
  nativeFilesNavigation,
  peekFile,
} from "./files-navigation.ts";
import { FilesOfflineNotice } from "./FilesOfflineNotice.tsx";
import { FilesRailHeader } from "./FilesRailHeader.tsx";
import { FilesRailList } from "./FilesRailList.tsx";
import { openInEditor, revealInFinder } from "./local-file-actions.ts";
import { insertPath, openAsPane } from "./terminal-actions.ts";

export interface FilesRailProps {
  readonly slice: Accessor<FilesRailSliceVm>;
  /** File Peek, which follows the selection while it is open. */
  readonly peek?: Accessor<FilePeekSliceVm> | undefined;
  readonly navigation?: FilesNavigation;
  readonly onRetry?: () => void;
  readonly onSelectTab?: (tab: "files" | "changes") => void;
  readonly onTogglePin?: () => void;
  readonly onSetFilter?: (open: boolean, query: string) => void;
  /** Terminal that `Insert path` goes to, `null` when there is none. */
  readonly insertTarget: Accessor<string | null>;
  /** Gives the keyboard to that terminal, so the next key goes on with the command there. */
  readonly onFocusTerminal: () => void;
  readonly skipNativeMenuPopup?: boolean;
  /** File or folder that the offline notice refuses from the start, for the `refused` board state. */
  readonly initialRefusedFile?: string | undefined;
}

function copy(text: string): void {
  void copyText(text, "the path");
}

/**
 * Files rail inside its own card (`DeskFiles.dc.html`, decisions 0081, 0133, 0134, 0159 and 0168,
 * `DU-013`, `SIGO-1112`).
 */
export function FilesRail(props: FilesRailProps) {
  const activeTab = computed(() => (props.slice().activeTab === "changes" ? "changes" : "files"));
  const isFilesTab = computed(() => activeTab() === "files");
  const isChangesTab = computed(() => activeTab() === "changes");
  const filterOpen = computed(() => props.slice().filterOpen);
  const refusedFile = signal<string | null>(props.initialRefusedFile ?? null);
  const go = props.navigation ?? nativeFilesNavigation;
  const refuseOffline = (path: string) => refusedFile.set(path.split("/").at(-1) ?? path);
  const navigation: FilesNavigation = {
    ...go,
    toggleDir: (path) => {
      const { offline, entries } = props.slice();
      const row = offline ? entries.find((entry) => entry.path === path) : undefined;
      if (row && !row.listed) refuseOffline(path);
      else go.toggleDir(path);
    },
    refuseOffline,
  };
  // Another Space, or a computer that is back, makes the refusal outdated.
  const offlineSpace = computed(() => (props.slice().offline ? props.slice().spaceId : null));
  let refusedIn = offlineSpace();
  effect(() => {
    if (offlineSpace() === refusedIn) return;
    refusedIn = offlineSpace();
    refusedFile.set(null);
  });
  const list = signal<ViewRef | undefined>(undefined);
  const filterInput = signal<InputRef | undefined>(undefined);

  const selectTab = (tab: "files" | "changes") => {
    if (props.onSelectTab) {
      props.onSelectTab(tab);
      return;
    }
    try {
      SigoFiles.setRailTab(tab);
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const togglePin = () => {
    if (props.onTogglePin) {
      props.onTogglePin();
      return;
    }
    try {
      SigoFiles.togglePin();
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const retry = () => {
    if (props.onRetry) {
      props.onRetry();
      return;
    }
    try {
      SigoFiles.setRailOpen(true, props.slice().spaceId);
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const setFilter = (open: boolean, query: string) => {
    if (props.onSetFilter) {
      props.onSetFilter(open, query);
      return;
    }
    try {
      SigoFiles.setFilter(open, query);
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const closeFilter = () => {
    setFilter(false, "");
    list()?.focus();
  };

  const openRowMenu = (path: string, kind: FileContextMenuInput["kind"], at: Point | undefined) => {
    const snap = props.slice();
    const fullPath = absolutePath(snap, path);
    const items = buildFileContextMenuItems({
      kind,
      isLocal: snap.isLocal,
      offline: snap.offline,
      insertTarget: props.insertTarget(),
      onPeek: () => peekFile(props.slice(), path, navigation),
      onOpenAsPane: () => void openAsPane(snap, fullPath),
      onInsertPath: () => {
        if (insertPath(snap, fullPath)) props.onFocusTerminal();
      },
      onCopyPath: () => copy(fullPath),
      onCopyRelativePath: () => copy(path),
      onOpenExternally: () => openInEditor(fullPath),
      onRevealInFinder: () => revealInFinder(fullPath),
    });
    void popupMenu(items, {
      menuId: `files-row-menu-${path}`,
      ...(at !== undefined && { at }),
      ...(props.skipNativeMenuPopup === true && { skipNativePopup: true }),
    });
  };

  return (
    <View
      testID="desk-files-rail"
      role="region"
      accessibilityLabel="Files"
      class="flex-1 h-full flex-col pl-1 pr-2 pb-2 overflow-hidden"
    >
      <FilesRailHeader
        slice={props.slice}
        isFilesTab={isFilesTab}
        isChangesTab={isChangesTab}
        filterOpen={filterOpen}
        onSelectTab={selectTab}
        onToggleFilter={() =>
          setFilter(!filterOpen(), filterOpen() ? "" : props.slice().filterQuery)
        }
        onFilterChange={(query) => setFilter(true, query)}
        onCloseFilter={closeFilter}
        filterRef={(input) => filterInput.set(input)}
        onTogglePin={togglePin}
        onRetry={retry}
      />

      <FilesRailList
        ref={(view) => list.set(view)}
        slice={props.slice}
        {...(props.peek && { peek: props.peek })}
        navigation={navigation}
        onOpenAsPane={(path) => void openAsPane(props.slice(), absolutePath(props.slice(), path))}
        onCopyPath={(path) => copy(absolutePath(props.slice(), path))}
        onOpenFilter={() => {
          if (filterOpen()) filterInput()?.focus();
          else setFilter(true, "");
        }}
        onCloseFilter={closeFilter}
        onRowMenu={openRowMenu}
      />

      <FilesOfflineNotice slice={props.slice} refusedFile={refusedFile} />
    </View>
  );
}
