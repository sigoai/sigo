import type { DeletedWorkspace, Workspace, WorkspaceColor } from "@sigo/workspaces/contract";
import { ChevronDown, Lock } from "lucide-react";
import { useRef } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InitialTile,
} from "../../ui/index.ts";

// Workspace switcher on the Workspace top bar (board DeskWorkspaceBar, decisions 0069 / 0076 / 0087): the open Workspace's tile and name,
// and a menu of every Workspace with its key, then `Recently deleted` (only Workspaces the Account owns and deleted, with the
// time left to restore and `Restore`), then `New Workspace…` and `Workspace settings` (for the open Workspace).
// `All Workspaces` arrives with the ticket that builds it.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Time left to restore a deleted Workspace, in whole days; the last day is urgent (board DeskWorkspaceBar, decision 0074). */
export function restoreTimeLeft(
  restoreUntil: number,
  now: number,
): { label: string; urgent: boolean } {
  const days = Math.floor((restoreUntil - now) / DAY_MS);
  if (days < 1) return { label: "Less than 1 day left", urgent: true };
  return { label: days === 1 ? "1 day left" : `${days} days left`, urgent: false };
}

const TONE = { "tile-1": 1, "tile-2": 2, "tile-3": 3, "tile-4": 4 } as const satisfies Record<
  WorkspaceColor,
  1 | 2 | 3 | 4
>;

const MENU_TILE = {
  "tile-1": "bg-fg-on-tile-1",
  "tile-2": "bg-fg-on-tile-2",
  "tile-3": "bg-fg-on-tile-3",
  "tile-4": "bg-fg-on-tile-4",
} satisfies Record<WorkspaceColor, string>;

export function workspaceTone(color: WorkspaceColor): 1 | 2 | 3 | 4 {
  return TONE[color];
}

export interface SwitcherMenu {
  readonly open: boolean;
  /** Time left to restore a Workspace is measured from here, so render stays pure. */
  readonly openedAt: number;
}

export function WorkspaceSwitcher({
  workspaces,
  current,
  deleted,
  onSelect,
  onNewWorkspace,
  onOpenSettings,
  onRestore,
  menu,
  onMenuChange,
}: {
  workspaces: readonly Workspace[];
  current: Workspace | undefined;
  /** Workspaces the Account owns and deleted that can still be restored; empty for everyone else. */
  deleted: readonly DeletedWorkspace[];
  onSelect: (workspaceId: string) => void;
  onNewWorkspace: () => void;
  onOpenSettings: () => void;
  onRestore: (workspaceId: string) => void;
  /** The view owns it: checking access moves this switcher to another header, where the menu has to stay open. */
  menu: SwitcherMenu;
  onMenuChange: (menu: SwitcherMenu) => void;
}) {
  // `New Workspace…` opens a dialog that takes focus; the menu must not pull focus back to its trigger as it closes.
  const handingOff = useRef(false);
  return (
    <DropdownMenu
      open={menu.open}
      onOpenChange={(open) => onMenuChange({ open, openedAt: open ? Date.now() : menu.openedAt })}
    >
      <DropdownMenuTrigger
        aria-label={current ? `${current.name}, switch Workspace` : "Workspaces, switch Workspace"}
        data-slot="workspace-switcher"
        className="inline-flex h-8.5 min-w-28 shrink-[9] cursor-pointer items-center gap-2 rounded-capsule border-0 bg-transparent pr-2 pl-1 text-body-lg font-semibold text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
      >
        {current && (
          <InitialTile name={current.name} tone={workspaceTone(current.color)} size="sm" />
        )}
        <span className="max-w-60 min-w-0 truncate">{current?.name ?? "Workspaces"}</span>
        <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // Board DeskWorkspaceBar names the menu "Workspaces" instead of Radix's default label from the trigger.
        aria-labelledby={undefined}
        aria-label="Workspaces"
        className="w-66"
        onCloseAutoFocus={(event) => {
          if (handingOff.current) event.preventDefault();
          handingOff.current = false;
        }}
      >
        {workspaces.length > 0 && (
          <>
            <DropdownMenuRadioGroup value={current?.id ?? ""} onValueChange={onSelect}>
              {workspaces.map((workspace) => {
                const only = workspace.memberCount === 1;
                return (
                  <DropdownMenuRadioItem
                    key={workspace.id}
                    value={workspace.id}
                    aria-label={`${workspace.name}${only ? ", private" : ""}`}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mx-0.5 size-3 flex-none rounded-tile",
                        MENU_TILE[workspace.color],
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                    {only && (
                      <Lock aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
                    )}
                    <span className="flex-none font-mono text-label text-fg-subtle">
                      {workspace.key}
                    </span>
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        {deleted.length > 0 && (
          <>
            <RecentlyDeleted deleted={deleted} now={menu.openedAt} onRestore={onRestore} />
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          onSelect={() => {
            handingOff.current = true;
            onNewWorkspace();
          }}
        >
          New Workspace…
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!current}
          onSelect={() => {
            handingOff.current = true;
            onOpenSettings();
          }}
        >
          Workspace settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RecentlyDeleted({
  deleted,
  now,
  onRestore,
}: {
  deleted: readonly DeletedWorkspace[];
  now: number;
  onRestore: (workspaceId: string) => void;
}) {
  return (
    <DropdownMenuGroup aria-labelledby="recently-deleted-heading">
      <DropdownMenuLabel id="recently-deleted-heading">Recently deleted</DropdownMenuLabel>
      {deleted.map((workspace) => {
        const left = restoreTimeLeft(workspace.restoreUntil, now);
        return (
          <div
            key={workspace.id}
            aria-label={`${workspace.name}, deleted, ${left.label}`}
            className="flex h-9 items-center gap-2.5 rounded-inner pr-1 pl-2 text-body"
          >
            <span
              aria-hidden="true"
              className={cn(
                "mx-0.5 size-3 flex-none rounded-tile opacity-45",
                MENU_TILE[workspace.color],
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col leading-4">
              <span className="truncate text-fg-muted">{workspace.name}</span>
              <span
                className={cn(
                  "text-label",
                  left.urgent ? "text-status-attention" : "text-fg-subtle",
                )}
              >
                {left.label}
              </span>
            </span>
            {/* A menu item, not a bare button, so arrow keys reach it; the menu stays open as the Workspace moves up. */}
            <DropdownMenuItem
              aria-label={`Restore ${workspace.name}`}
              className="h-6 flex-none rounded-capsule bg-fill-strong px-2.5 py-0 text-label font-medium"
              onSelect={(event) => {
                event.preventDefault();
                onRestore(workspace.id);
              }}
            >
              Restore
            </DropdownMenuItem>
          </div>
        );
      })}
    </DropdownMenuGroup>
  );
}

export function OnlyYou() {
  return (
    <span className="inline-flex flex-none items-center gap-1 pr-1.5 text-label text-fg-subtle">
      <Lock aria-hidden="true" className="size-3" />
      Only you
    </span>
  );
}
