import type { FilesTreeModel, FilesTreeStoreState } from "@sigo/files/client";
import { formatFilesOfflineNoticeDetail } from "@sigo/files/client";
import type { RefObject } from "react";

import { AnimatePresence, m, presence } from "../../ui/motion/index.ts";
import { FilesRowContextMenu } from "./file-actions-menu.tsx";
import { FilesFilterBar } from "./files-filter-bar.tsx";
import { FilesRailHeaderActions, FilesRailPinButton } from "./files-rail-chrome.tsx";

export type FilesRailSnapshot = Pick<
  FilesTreeStoreState,
  | "activeRoot"
  | "activeRootKey"
  | "changedOnly"
  | "changes"
  | "computerName"
  | "filterLoading"
  | "filterOpen"
  | "filterQuery"
  | "filterTotalMatches"
  | "filterTruncated"
  | "isRemoteComputer"
  | "pinned"
  | "rootError"
  | "rootLoading"
>;

export function FilesRailHeader({
  showInlineClose,
  hint,
  snapshot,
  model,
  onClose,
  onOpenFilter,
  onCloseFilter,
  rootName,
  rootDetail,
}: {
  readonly showInlineClose: boolean;
  readonly hint: string | undefined;
  readonly snapshot: FilesRailSnapshot;
  readonly model: FilesTreeModel;
  readonly onClose: (() => void) | undefined;
  readonly onOpenFilter: () => void;
  readonly onCloseFilter: () => void;
  readonly rootName: string;
  readonly rootDetail: string;
}) {
  return (
    <>
      <header className="files-rail-header" data-inline-toggle={showInlineClose || undefined}>
        <h2 className="files-rail-title">Files</h2>
        <span className="files-rail-spacer" />
        <FilesRailHeaderActions
          filterOpen={snapshot.filterOpen}
          changedOnly={snapshot.changedOnly}
          hint={hint}
          showInlineClose={showInlineClose}
          onClose={onClose}
          onToggleFilter={() => {
            if (snapshot.filterOpen) onCloseFilter();
            else onOpenFilter();
          }}
          onToggleChangedOnly={() => model.toggleChangedOnly()}
        />
      </header>

      <div className="files-root-row" data-slot="files-root-row">
        <span className="files-root-name" title={rootName}>
          {rootName}
        </span>
        <span className="files-root-detail" title={rootDetail || undefined}>
          {rootDetail}
        </span>
        <FilesRailPinButton pinned={snapshot.pinned} onTogglePin={() => model.togglePin()} />
      </div>
    </>
  );
}

export function FilesRailFilter({
  inputRef,
  snapshot,
  model,
  onClose,
  onFocusTree,
  onActivateFile,
}: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly snapshot: FilesRailSnapshot;
  readonly model: FilesTreeModel;
  readonly onClose: () => void;
  readonly onFocusTree: () => void;
  readonly onActivateFile: (filePath: string) => void;
}) {
  return (
    <AnimatePresence initial={false}>
      {snapshot.filterOpen && (
        <m.div key="files-filter" {...presence.collapse} className="flex-none overflow-hidden">
          <FilesFilterBar
            inputRef={inputRef}
            query={snapshot.filterQuery}
            loading={snapshot.filterLoading}
            totalMatches={snapshot.filterTotalMatches}
            truncated={snapshot.filterTruncated}
            onChangeQuery={(nextQuery) => model.setFilterQuery(nextQuery)}
            onClose={onClose}
            onFocusTree={onFocusTree}
            onSubmit={() => {
              const current = model.getSnapshot();
              const targetRow =
                current.rows.find(
                  (row): row is Extract<(typeof current.rows)[number], { kind: "entry" }> =>
                    row.kind === "entry" &&
                    row.entry.kind !== "dir" &&
                    (current.focusedPath === null || row.entry.path === current.focusedPath),
                ) ??
                current.rows.find(
                  (row): row is Extract<(typeof current.rows)[number], { kind: "entry" }> =>
                    row.kind === "entry" && row.entry.kind !== "dir",
                );
              if (targetRow) {
                model.select(targetRow.entry.path);
                onActivateFile(targetRow.entry.path);
              }
            }}
          />
        </m.div>
      )}
    </AnimatePresence>
  );
}

export function FilesRailContextMenu({
  name,
  x,
  y,
  items,
  handlers,
  onClose,
}: {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly items: ReturnType<typeof import("./file-actions-menu.tsx").buildFileActionMenuItems>;
  readonly handlers: Parameters<
    typeof import("./file-actions-menu.tsx").FilesRowContextMenu
  >[0]["handlers"];
  readonly onClose: () => void;
}) {
  return (
    <FilesRowContextMenu
      name={name}
      x={x}
      y={y}
      items={items}
      handlers={handlers}
      onClose={onClose}
    />
  );
}

export function FilesRailNotices({
  isOffline,
  snapshot,
  savedAt,
  nowMs,
  offlineBlockedFile,
}: {
  readonly isOffline: boolean;
  readonly snapshot: FilesRailSnapshot;
  readonly savedAt: number | null;
  readonly nowMs: number;
  readonly offlineBlockedFile: string | null;
}) {
  return (
    <>
      {isOffline && (
        <div role="status" className="files-rail-notice" data-slot="files-offline-notice">
          <span className="files-rail-notice-title">Computer offline</span>
          <span className="files-rail-notice-detail">
            {formatFilesOfflineNoticeDetail(savedAt, nowMs)}
          </span>
          {offlineBlockedFile && (
            <span className="files-rail-notice-detail" data-slot="files-offline-blocked">
              Cannot open {offlineBlockedFile} while offline.
            </span>
          )}
        </div>
      )}

      {!isOffline && snapshot.changes?.unavailable && !snapshot.rootError && (
        <div role="status" className="files-rail-notice" data-slot="files-changes-unavailable">
          <span className="files-rail-notice-detail">Changes unavailable</span>
        </div>
      )}

      {!isOffline && snapshot.rootError && (
        <div role="status" className="files-rail-notice">
          <span className="files-rail-notice-detail">{snapshot.rootError}</span>
        </div>
      )}
    </>
  );
}
