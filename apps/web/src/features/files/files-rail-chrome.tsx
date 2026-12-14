import { runShortcut, useShortcutHint } from "../workbench/shortcuts.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";

function PanelRightIcon() {
  return (
    <svg
      width={17}
      height={17}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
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
      width={16}
      height={16}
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

function ChangedOnlyIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <rect x="3" y="2" width="10" height="12" rx="2" />
      <path d="M8 4.8v3.4M6.3 6.5h3.4M6.3 11h3.4" />
    </svg>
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

export function FilesRailHeaderActions({
  filterOpen,
  changedOnly,
  hint,
  showInlineClose,
  onClose,
  onToggleFilter,
  onToggleChangedOnly,
}: {
  readonly filterOpen: boolean;
  readonly changedOnly: boolean;
  readonly hint: string | undefined;
  readonly showInlineClose: boolean;
  readonly onClose: (() => void) | undefined;
  readonly onToggleFilter: () => void;
  readonly onToggleChangedOnly: () => void;
}) {
  return (
    <div className="files-rail-actions">
      <button
        type="button"
        data-files-filter-toggle=""
        aria-label="Filter files"
        aria-pressed={filterOpen}
        title="Filter files /"
        onClick={onToggleFilter}
        className="files-icon-btn"
        data-active={filterOpen || undefined}
      >
        <FilterIcon />
      </button>
      <button
        type="button"
        data-files-changed-toggle=""
        aria-label="Show changed files only"
        aria-pressed={changedOnly}
        title="Changed files only"
        onClick={onToggleChangedOnly}
        className="files-icon-btn"
        data-active={changedOnly || undefined}
      >
        <ChangedOnlyIcon />
      </button>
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
