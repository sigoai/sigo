import { webKeyboardHost } from "@sigo/keymap";
import { Link } from "@tanstack/react-router";
import { FolderOpen, GitBranch, Pencil } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  InitialTile,
  StatusDot,
  toast,
} from "../../ui/index.ts";
import { desktopFileActionResultSchema } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import type { ComputerSpace } from "./computer-spaces.ts";
import { useSpaceRowSelected } from "./pending-choice.ts";
import { consumeFocusKey } from "./shortcuts.ts";
import { opensHere } from "./use-open-scene.ts";
import { useSpaceChosen } from "./use-workbench-selection.ts";
import { spaceLink } from "./workbench-links.ts";

// Sidebar row for one Space (MainCards board): selection, nested worktree label, inline rename, and opening its folder on Desktop.

function folderManagerLabel(): string {
  const { platform } = webKeyboardHost(navigator.userAgent);
  if (platform === "macos") return "Open in Finder";
  if (platform === "windows") return "Open in File Explorer";
  return "Open in File Manager";
}

async function openSpaceFolder(openFolder: (path: string) => Promise<unknown>, folder: string) {
  const parsed = desktopFileActionResultSchema.safeParse(await openFolder(folder));
  if (!parsed.success || !parsed.data.ok) toast.error("Could not open the folder.");
}

/**
 * Sidebar row for a Space. Subscribes only to its own selection (SIGO-290): driven by the window selection store during in-place local presentation switches,
 * otherwise by the Space currently shown in the URL; during full handoff preparation, highlight follows the preparing selection (ADR-0025 revision).
 */
export function SpaceRow({
  environmentId,
  local,
  space,
  status,
  offline,
  current: routed,
  canRename,
  onRename,
  onOpen,
}: {
  environmentId: string;
  /** The Space's Computer is this computer, so its folder can be opened in the OS file manager. */
  local: boolean;
  space: ComputerSpace;
  status: "attention" | "active" | undefined;
  offline: boolean;
  current: boolean;
  canRename: boolean;
  onRename: (name: string) => void;
  onOpen: () => void;
}) {
  const key = { environmentId, coreId: space.coreId, spaceId: space.spaceId };
  const current = useSpaceChosen(key, routed);
  const selected = useSpaceRowSelected(key, current);
  const branch = space.repository?.branch;
  const [renaming, setRenaming] = useState(false);
  const settled = useRef(false);
  const composing = useRef(false);
  // DeskShell worktree row rule: show one label only — branch when its last segment matches the name, otherwise the name; the other goes in tooltip.
  const nestedLabel =
    space.nested && branch && branch.split("/").at(-1) === space.name ? branch : space.name;
  const nestedTitle = space.nested ? branch || space.name : undefined;
  const openFolder = useDesktopBridge()?.files?.openFolder;
  // Remote machine Spaces live on another computer even when listed under this one.
  const folder = local && !space.machine ? (space.repository?.path ?? space.folder) : undefined;

  function commitRename(apply: boolean, next: string) {
    if (settled.current) return;
    settled.current = true;
    setRenaming(false);
    if (!apply) return;
    const trimmed = next.trim();
    if (trimmed !== space.name) onRename(trimmed);
  }

  function onRenameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || (event.key !== "Enter" && event.key !== "Escape")) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!consumeFocusKey(event.nativeEvent)) return;
    event.stopPropagation();
    commitRename(event.key === "Enter", event.currentTarget.value);
  }

  if (renaming) {
    return (
      <div
        className={`flex items-center gap-2 rounded-row ${
          space.nested ? "h-7 pr-2 pl-10" : "h-8.5 px-2"
        }`}
      >
        {space.nested ? (
          <GitBranch aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
        ) : (
          <InitialTile name={space.name} />
        )}
        <input
          aria-label="Space name"
          defaultValue={space.name}
          maxLength={100}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={onRenameKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onBlur={(event) => commitRename(!composing.current, event.currentTarget.value)}
          className="h-6.5 min-w-0 flex-1 rounded-capsule border border-line-well-focus bg-fill-regular px-2 text-body font-medium text-fg outline-none"
        />
      </div>
    );
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Link
          {...spaceLink(environmentId, space.coreId, space.spaceId)}
          role="button"
          aria-pressed={current}
          data-selected={selected || undefined}
          data-slot="space-row"
          data-environment-id={environmentId}
          data-core-id={space.coreId}
          data-space-id={space.spaceId}
          data-nested={space.nested ? "true" : undefined}
          title={nestedTitle}
          onKeyDown={(event) => {
            if (event.key === " " && !event.repeat) {
              event.preventDefault();
              event.currentTarget.click();
            }
          }}
          onClick={(event) => {
            if (!opensHere(event)) return;
            event.preventDefault();
            onOpen();
          }}
          className={`flex items-center rounded-row border-0 bg-transparent text-left no-underline hover:bg-fill-hover data-selected:bg-fill-selected ${
            space.nested
              ? "h-7 gap-2 pr-2 pl-10 text-body-sm text-fg-muted!"
              : `h-8.5 gap-2.5 px-2 text-body-lg ${offline ? "text-fg-subtle!" : "text-fg!"}`
          }`}
        >
          {space.nested ? (
            <GitBranch aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
          ) : (
            <InitialTile
              name={space.name}
              className={offline ? "bg-fill-regular text-fg-subtle" : undefined}
            />
          )}
          {/* The name keeps its width until it alone fills the row; machine, core and branch truncate first. */}
          <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
            <span className={space.nested ? "truncate" : "max-w-full flex-none truncate"}>
              {nestedLabel}
            </span>
            {space.nested && <span className="sr-only">Linked worktree</span>}
            {space.machine && (
              <span
                data-slot="space-machine"
                title={`hc machine ${space.machine.name}`}
                className="min-w-0 truncate text-caption text-fg-subtle"
              >
                {space.machine.name}
              </span>
            )}
            {space.core && (
              <span data-slot="space-core" className="min-w-0 truncate text-caption text-fg-subtle">
                {space.core}
              </span>
            )}
            {!space.nested && branch && (
              <span data-slot="space-branch" className="min-w-0 truncate text-label text-fg-subtle">
                {branch}
              </span>
            )}
          </span>
          {!space.nested && space.repository?.behind && (
            <span
              data-slot="space-behind"
              title="Behind remote"
              className="flex-none font-mono text-caption text-status-attention"
            >
              ↓{space.repository.behind}
            </span>
          )}
          {space.nested && status && <StatusDot status={status} variant="dot" />}
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          disabled={!canRename}
          onSelect={() => {
            settled.current = false;
            setRenaming(true);
          }}
        >
          <Pencil aria-hidden="true" />
          Rename Space
        </ContextMenuItem>
        {openFolder && folder && (
          <ContextMenuItem onSelect={() => void openSpaceFolder(openFolder, folder)}>
            <FolderOpen aria-hidden="true" />
            {folderManagerLabel()}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
