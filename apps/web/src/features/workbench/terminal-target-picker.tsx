import { ChevronDown, Monitor } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InitialTile,
} from "../../ui/index.ts";
import type { TerminalTarget } from "./new-terminal.ts";

/**
 * "Where": breadcrumb button in the dialog (Computer / Space / worktree branch) that opens a list of worktrees grouped by Space;
 * when multiple Computers are present, group by Computer first (F6b) with Computer names as section headers.
 */
export function TargetPicker({
  labelledBy,
  computer,
  targets,
  target,
  onChoose,
}: {
  labelledBy: string;
  computer: string;
  targets: readonly TerminalTarget[];
  target: TerminalTarget | undefined;
  onChoose: (key: string) => void;
}) {
  const computers = [...new Set(targets.map(({ environmentId }) => environmentId))];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-labelledby={labelledBy}
        disabled={!target}
        className="flex h-8.5 w-full min-w-0 cursor-pointer items-center gap-2 rounded-capsule border-0 bg-fill-regular pr-3 pl-3.5 text-left text-body whitespace-nowrap text-fg transition-colors hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-60"
      >
        <span className="max-w-40 min-w-0 truncate text-label text-fg-subtle">{computer}</span>
        {target && (
          <>
            <span className="text-fg-subtle">/</span>
            <InitialTile name={target.spaceName} size="sm" className="size-4.5" />
            <span data-slot="target-space" className="min-w-0 truncate font-medium">
              {target.spaceName}
            </span>
            <span className="text-fg-subtle">/</span>
            <span data-slot="target-worktree" className="flex-none font-medium">
              {target.worktreeName ?? "Home directory"}
            </span>
          </>
        )}
        <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">{target?.branch}</span>
        <ChevronDown aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-(--radix-dropdown-menu-trigger-width)">
        <DropdownMenuRadioGroup value={target?.key ?? ""} onValueChange={onChoose}>
          {computers.map((environmentId, index) => {
            const own = targets.filter((item) => item.environmentId === environmentId);
            return (
              <div key={environmentId} role="group" aria-label={own[0]?.computer}>
                {computers.length > 1 && (
                  <>
                    {index > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuLabel
                      data-slot="target-computer"
                      className="flex items-center gap-2 text-caption text-fg-subtle"
                    >
                      <Monitor aria-hidden="true" className="size-3" />
                      {own[0]?.computer}
                    </DropdownMenuLabel>
                  </>
                )}
                <SpaceGroups items={own} />
              </div>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Targets on a single Computer: grouped by Space with Space tile and name as section headers. */
function SpaceGroups({ items }: { items: readonly TerminalTarget[] }) {
  const spaces = [...new Set(items.map(({ coreId, spaceId }) => `${coreId}\n${spaceId}`))];
  return spaces.map((space) => {
    const own = items.filter(({ coreId, spaceId }) => `${coreId}\n${spaceId}` === space);
    const [first] = own;
    if (!first) return null;
    return (
      <div key={space}>
        <DropdownMenuLabel className="flex items-center gap-2">
          <InitialTile name={first.spaceName} />
          {first.spaceName}
        </DropdownMenuLabel>
        {own.map((item) => (
          <DropdownMenuRadioItem key={item.key} value={item.key}>
            <span className="font-medium">{item.worktreeName ?? "Home directory"}</span>
            {item.branch && <span className="text-fg-subtle">{item.branch}</span>}
          </DropdownMenuRadioItem>
        ))}
      </div>
    );
  });
}
