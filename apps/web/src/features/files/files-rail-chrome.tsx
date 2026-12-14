import { cn } from "../../ui/index.ts";
import { runShortcut, useShortcutHint } from "../workbench/shortcuts.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";

function PanelRightIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      aria-hidden="true"
    >
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M10 3v10" />
    </svg>
  );
}

function FilterIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2L13.5 13.5" />
    </svg>
  );
}

function FilesTabIcon() {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinejoin="round"
      aria-hidden="true"
      className="flex-none"
    >
      <path d="M4 2.5h5l3 3V13a.5.5 0 01-.5.5h-7A.5.5 0 014 13z" />
      <path d="M9 2.5v3h3" />
    </svg>
  );
}

function ChangesTabIcon() {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="flex-none"
    >
      <circle cx="4.5" cy="3.8" r="1.6" />
      <circle cx="11.5" cy="12.2" r="1.6" />
      <path d="M4.5 5.4v3.1a3.7 3.7 0 003.7 3.7h1.7" />
    </svg>
  );
}

/** Rail view tab (Files / Changes): icon + label; the Windows custom title bar keeps the icons only. */
function railTabClass(selected: boolean): string {
  return cn(
    "inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-inner px-2.25 text-body focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-line-focus in-data-[titlebar=custom]:px-1.75",
    selected
      ? "bg-fill-selected font-medium text-fg"
      : "bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg",
  );
}

function PinIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 2.5h4l-.5 4 2 2.5h-7l2-2.5zM8 9v4.5" />
    </svg>
  );
}

/** Persistent top-right Files rail toggle anchor pinned at the shell root (mirrors left sidebar toggle); runs the `toggle-files` Command. */
export function FilesRailToggleButton({ open }: { readonly open: boolean }) {
  const stores = useWorkbenchStores();
  const hint = useShortcutHint("toggle-files");
  const label = open ? "Hide files" : "Show files";
  return (
    <button
      type="button"
      data-files-toggle=""
      data-active={open || undefined}
      aria-label={label}
      aria-pressed={open}
      title={hint ? `Files ${hint}` : "Files"}
      onClick={() => runShortcut("toggle-files", stores)}
      className="files-icon-btn"
    >
      <PanelRightIcon />
    </button>
  );
}

export function FilesRailTabs({
  changedOnly,
  changeCount,
  onShowFiles,
  onShowChanges,
}: {
  readonly changedOnly: boolean;
  readonly changeCount: number;
  readonly onShowFiles: () => void;
  readonly onShowChanges: () => void;
}) {
  return (
    <div role="tablist" aria-label="Right rail view" className="flex items-center gap-0.5">
      <button
        type="button"
        role="tab"
        aria-selected={!changedOnly}
        aria-label="Files"
        title="Files"
        onClick={onShowFiles}
        className={railTabClass(!changedOnly)}
      >
        <FilesTabIcon />
        <span className="in-data-[titlebar=custom]:hidden">Files</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={changedOnly}
        aria-label={
          changeCount > 0
            ? `Changes, ${changeCount} ${changeCount === 1 ? "file" : "files"}`
            : "Changes"
        }
        title="Changes: uncommitted, relative to HEAD"
        onClick={onShowChanges}
        className={railTabClass(changedOnly)}
      >
        <ChangesTabIcon />
        <span className="in-data-[titlebar=custom]:hidden">Changes</span>
        {changeCount > 0 && (
          <span className="font-mono text-caption text-fg-subtle">{changeCount}</span>
        )}
      </button>
    </div>
  );
}

export function FilesRailHeaderActions({
  hint,
  showInlineClose,
  onClose,
}: {
  readonly hint: string | undefined;
  readonly showInlineClose: boolean;
  readonly onClose: (() => void) | undefined;
}) {
  return (
    <div className="files-rail-actions">
      {showInlineClose && onClose && (
        <button
          type="button"
          data-files-toggle=""
          aria-label="Hide files"
          aria-pressed={true}
          title={hint ? `Files ${hint}` : "Files"}
          onClick={onClose}
          className="files-icon-btn"
          data-active="true"
        >
          <PanelRightIcon />
        </button>
      )}
    </div>
  );
}

/** Same 24px root-row icon button as the pin. */
export function FilesRailFilterButton({
  filterOpen,
  onToggleFilter,
}: {
  readonly filterOpen: boolean;
  readonly onToggleFilter: () => void;
}) {
  return (
    <button
      type="button"
      data-files-filter-toggle=""
      aria-label="Filter files"
      aria-pressed={filterOpen}
      title="Filter files /"
      onClick={onToggleFilter}
      className="files-pin-btn"
      data-active={filterOpen || undefined}
    >
      <FilterIcon />
    </button>
  );
}

export function FilesRailPinButton({
  pinned,
  onTogglePin,
}: {
  readonly pinned: boolean;
  readonly onTogglePin: () => void;
}) {
  return (
    <button
      type="button"
      data-files-pin=""
      aria-label="Keep this folder"
      aria-pressed={pinned}
      title={
        pinned
          ? "Pinned to this folder. Click to follow the focused pane."
          : "Follows the focused pane. Click to keep this folder."
      }
      onClick={onTogglePin}
      className="files-pin-btn"
      data-active={pinned || undefined}
    >
      <PinIcon />
    </button>
  );
}
