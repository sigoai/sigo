import { webKeyboardHost } from "@sigo/keymap";
import { Link } from "@tanstack/react-router";
import { FolderOpen, GitBranch, Pencil } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import {
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  InitialTile,
  SplitSidebarNestGuide,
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

// Sidebar row for one Space (DeskShell board, decision 0149): selection, nested worktree label, inline rename, and opening its folder on Desktop.
// Space rows are 30px with an 18px neutral letter tile; linked worktrees are 26px rows hanging off the Space on the elbow guide.

/** Neutral 18px Space tile: identity comes from the name, so the tile carries no per-Space color. */
const TILE = "size-4.5 bg-fill-regular text-caption leading-none font-semibold text-fg-muted";
const OFFLINE_TILE = "bg-fill-faint text-fg-subtle";
/** Metadata steps up from fg-subtle to fg-muted on the selected fill so it stays readable. */
const META = "text-caption text-fg-subtle group-data-selected/space:text-fg-muted";

// shortcut: the computer does not report a repository's default branch yet, so only main and master are hidden; read the reported default once it exists.
function defaultBranch(branch: string) {
  return branch === "main" || branch === "master";
}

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
  moreNested,
  canRename,
  onRename,
  onOpen,
}: {
  environmentId: string;
  /** The Space's Computer is this computer, so its folder can be opened in the OS file manager. */
  local: boolean;
  space: ComputerSpace;
  status: "attention" | "active" | undefined;
  /** For a linked worktree row: another worktree of the same Space follows, so the guide line runs on past this row. */
  moreNested: boolean;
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
          space.nested ? "h-6.5 pr-2 pl-8.5" : "h-7.5 px-2"
        }`}
      >
        {space.nested ? (
          <GitBranch aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
        ) : (
          <InitialTile name={space.name} className={TILE} />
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
          data-branch={branch || undefined}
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
          className={cn(
            "group/space flex items-center gap-2 rounded-row border-0 bg-transparent text-left text-body no-underline hover:bg-fill-hover data-selected:bg-fill-selected",
            space.nested
              ? "relative h-6.5 pr-2 pl-8.5 text-fg-muted!"
              : ["h-7.5 px-2", offline ? "text-fg-subtle!" : "text-fg!"],
          )}
        >
          {space.nested ? (
            <>
              <SplitSidebarNestGuide continues={[moreNested]} />
              <GitBranch aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
            </>
          ) : (
            <InitialTile name={space.name} className={cn(TILE, offline && OFFLINE_TILE)} />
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
                className={cn("min-w-0 truncate", META)}
              >
                {space.machine.name}
              </span>
            )}
            {space.core && (
              <span data-slot="space-core" className={cn("min-w-0 truncate", META)}>
                {space.core}
              </span>
            )}
            {!space.nested && branch && !defaultBranch(branch) && (
              <span data-slot="space-branch" className={cn("min-w-0 truncate", META)}>
                {branch}
              </span>
            )}
          </span>
          {!space.nested && space.repository?.behind && (
            <span
              data-slot="space-behind"
              title="Behind remote"
              className={cn("flex-none font-mono", META)}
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
