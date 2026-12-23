import { type Accessor, Clipboard, computed, type Point, signal, Text, View } from "nsh";
import { type FilesRailSliceVm, SigoFiles } from "sigo-native";

import { clampRightRailWidth } from "../shell/narrow-window.ts";
import { List, popupMenu } from "../ui/index.ts";
import { buildFileContextMenuItems } from "./file-helpers.ts";
import { FilesRailHeader } from "./FilesRailHeader.tsx";
import { renderFilesChangeRow, renderFilesTreeRow } from "./FilesRailRows.tsx";

export interface FilesRailProps {
  readonly slice: Accessor<FilesRailSliceVm>;
  readonly mode: Accessor<"inline" | "overlay">;
  readonly width?: Accessor<number>;
  readonly onWidthChange?: (nextWidth: number) => void;
  readonly onClose: () => void;
  readonly onRetry?: () => void;
  readonly onSelectTab?: (tab: "files" | "changes") => void;
  readonly onToggleDir?: (path: string) => void;
  readonly onOpenFile?: (path: string, mode?: "file" | "diff") => void;
  readonly onTogglePin?: () => void;
  readonly onSetFilter?: (open: boolean, query: string) => void;
  readonly onSelectPath?: (path: string | null) => void;
  readonly onInsertPath?: (path: string) => void;
  readonly skipNativeMenuPopup?: boolean;
}

const SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6] as const;

/**
 * Flat `Files` right rail (`DeskFiles.dc.html`, Decisions 0058 / 0081 / 0133 / 0134 / 0159,
 * `DU-013`, `SIGO-1112`).
 */
export function FilesRail(props: FilesRailProps) {
  const resizing = signal(false);
  const dragStartX = signal(0);
  const dragStartWidth = signal(340);

  const activeTab = computed(() => (props.slice().activeTab === "changes" ? "changes" : "files"));
  const isFilesTab = computed(() => activeTab() === "files");
  const isChangesTab = computed(() => activeTab() === "changes");
  const filterOpen = computed(() => props.slice().filterOpen);
  const selectedPath = computed(() => props.slice().selectedPath);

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

  const toggleDir = (path: string) => {
    if (props.onToggleDir) {
      props.onToggleDir(path);
      return;
    }
    try {
      SigoFiles.toggleDir(path);
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const openFile = (path: string, mode?: "file" | "diff") => {
    if (props.slice().offline) return;
    if (props.onOpenFile) {
      props.onOpenFile(path, mode);
      return;
    }
    try {
      SigoFiles.openFilePeek(path, mode ?? null);
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const selectPath = (path: string | null) => {
    if (props.onSelectPath) {
      props.onSelectPath(path);
      return;
    }
    try {
      SigoFiles.selectPath(path);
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

  const openRowMenu = (path: string, at?: Point) => {
    const snap = props.slice();
    const fullPath =
      snap.rootPath.length > 0 ? `${snap.rootPath.replace(/\/$/, "")}/${path}` : path;
    const items = buildFileContextMenuItems({
      path,
      isLocal: snap.isLocal,
      onPeek: () => openFile(path, isChangesTab() ? "diff" : "file"),
      ...(props.onInsertPath ? { onInsertPath: () => props.onInsertPath!(path) } : {}),
      onCopyPath: () => {
        void Clipboard.writeText(fullPath).catch(() => {
          // Non-fatal in headless tests.
        });
      },
      onCopyRelativePath: () => {
        void Clipboard.writeText(path).catch(() => {
          // Non-fatal in headless tests.
        });
      },
      onRevealInFinder: () => {
        try {
          SigoFiles.revealInFinder(fullPath);
        } catch {
          // Non-fatal in standalone fixtures.
        }
      },
    });
    void popupMenu(items, {
      menuId: `files-row-menu-${path}`,
      ...(at !== undefined && { at }),
      ...(props.skipNativeMenuPopup === true && { skipNativePopup: true }),
    });
  };

  const handleKeyDown = (event: { readonly key: string }) => {
    if (event.key === "Escape") {
      if (filterOpen()) {
        setFilter(false, "");
        return;
      }
      if (props.mode() === "overlay") {
        props.onClose();
      }
      return;
    }
    if (event.key === "/" && !filterOpen()) {
      setFilter(true, "");
      return;
    }
    const snap = props.slice();
    const rows = isFilesTab() ? snap.entries : snap.changes;
    if (rows.length === 0) return;
    const idx = rows.findIndex((r) => r.path === snap.selectedPath);
    if (event.key === "ArrowDown") {
      const next = rows[Math.min(rows.length - 1, idx + 1)];
      if (next) selectPath(next.path);
    } else if (event.key === "ArrowUp") {
      const prev = rows[Math.max(0, idx <= 0 ? 0 : idx - 1)];
      if (prev) selectPath(prev.path);
    } else if ((event.key === "Enter" || event.key === " ") && idx >= 0) {
      if (isFilesTab()) {
        const row = snap.entries[idx];
        if (!row) return;
        if (row.isDirectory) {
          toggleDir(row.path);
        } else {
          openFile(row.path, "file");
        }
      } else {
        const row = snap.changes[idx];
        if (row) openFile(row.path, "diff");
      }
    }
  };

  return (
    <View
      testID="desk-files-rail"
      role="region"
      accessibilityLabel="Files"
      class="relative flex-1 h-full flex-row bg-surface-ground overflow-hidden"
      onKeyDown={handleKeyDown}
    >
      <View
        testID="files-rail-resize-handle"
        role="adjustable"
        accessibilityLabel="Resize Files sidebar"
        class={
          resizing()
            ? "w-[4px] h-full shrink-0 bg-accent cursor-ew-resize"
            : "w-[4px] h-full shrink-0 bg-line-hair hover:bg-accent cursor-ew-resize"
        }
        onPanStart={(event) => {
          resizing.set(true);
          dragStartX.set(event.origin.x);
          dragStartWidth.set(props.width?.() ?? 340);
        }}
        onMouseMove={(event) => {
          if (!resizing()) return;
          props.onWidthChange?.(
            clampRightRailWidth(dragStartWidth() - (event.pagePosition.x - dragStartX())),
          );
        }}
        onPanEnd={(event) => {
          if (resizing() && !event.cancelled) {
            props.onWidthChange?.(clampRightRailWidth(dragStartWidth() - event.translation.x));
          }
          resizing.set(false);
        }}
      />

      <View class="flex-1 h-full flex-col pr-2 pb-2 overflow-hidden">
        <FilesRailHeader
          slice={props.slice}
          mode={props.mode}
          isFilesTab={isFilesTab}
          isChangesTab={isChangesTab}
          filterOpen={filterOpen}
          onSelectTab={selectTab}
          onToggleFilter={() =>
            setFilter(!filterOpen(), filterOpen() ? "" : props.slice().filterQuery)
          }
          onFilterChange={(query) => setFilter(true, query)}
          onTogglePin={togglePin}
          onClose={props.onClose}
          onRetry={retry}
        />

        {() =>
          isFilesTab() ? (
            props.slice().loading && props.slice().entries.length === 0 ? (
              <View
                testID="files-loading-skeleton"
                role="status"
                accessibilityLabel="Loading files"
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
            ) : (
              <List
                testID="files-tree-list"
                each={props.slice().entries}
                keyExtractor={(item) => item?.path ?? ""}
                estimatedItemSize={27}
                class="flex-1 pl-1 pt-1"
              >
                {(item) => {
                  const row = item();
                  if (!row) return null;
                  return renderFilesTreeRow({
                    item: row,
                    selected: selectedPath() === row.path,
                    onPress: () => {
                      selectPath(row.path);
                      if (row.isDirectory) {
                        toggleDir(row.path);
                      } else {
                        openFile(row.path, "file");
                      }
                    },
                    onContextMenu: (point) => {
                      selectPath(row.path);
                      openRowMenu(row.path, point);
                    },
                  });
                }}
              </List>
            )
          ) : null
        }

        {() =>
          isChangesTab() ? (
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
                testID="files-changes-list"
                each={props.slice().changes}
                keyExtractor={(item) => item?.path ?? ""}
                estimatedItemSize={42}
                class="flex-1 pl-1 pt-0.5"
              >
                {(item) => {
                  const row = item();
                  if (!row) return null;
                  return renderFilesChangeRow({
                    item: row,
                    selected: selectedPath() === row.path,
                    onPress: () => {
                      selectPath(row.path);
                      openFile(row.path, "diff");
                    },
                    onContextMenu: (point) => {
                      selectPath(row.path);
                      openRowMenu(row.path, point);
                    },
                  });
                }}
              </List>
            </View>
          ) : null
        }
      </View>
    </View>
  );
}
