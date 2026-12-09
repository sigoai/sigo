import type { Space, SpaceColor } from "@sigo/spaces/contract";
import { ChevronDown, Lock } from "lucide-react";
import { useRef } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SpaceTile,
} from "../../ui/index.ts";

// Space switcher on the Space top bar (board DeskSpaceBar, decisions 0069 / 0076 / 0087): the open Space's tile and name,
// and a menu of every Space with its key, then `New Space…` and `Space settings` (for the open Space).
// `All Spaces` and `Recently deleted` arrive with the tickets that build them.

const TONE = { "tile-1": 1, "tile-2": 2, "tile-3": 3, "tile-4": 4 } as const satisfies Record<
  SpaceColor,
  1 | 2 | 3 | 4
>;

const MENU_TILE = {
  "tile-1": "bg-fg-on-tile-1",
  "tile-2": "bg-fg-on-tile-2",
  "tile-3": "bg-fg-on-tile-3",
  "tile-4": "bg-fg-on-tile-4",
} satisfies Record<SpaceColor, string>;

export function spaceTone(color: SpaceColor): 1 | 2 | 3 | 4 {
  return TONE[color];
}

export function SpaceSwitcher({
  spaces,
  current,
  onSelect,
  onNewSpace,
  onOpenSettings,
}: {
  spaces: readonly Space[];
  current: Space | undefined;
  onSelect: (spaceId: string) => void;
  onNewSpace: () => void;
  onOpenSettings: () => void;
}) {
  // `New Space…` opens a dialog that takes focus; the menu must not pull focus back to its trigger as it closes.
  const handingOff = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={current ? `${current.name}, switch Space` : "Spaces, switch Space"}
        data-slot="space-switcher"
        className="inline-flex h-8.5 flex-none cursor-pointer items-center gap-2 rounded-capsule border-0 bg-transparent pr-2 pl-1 text-body-lg font-semibold text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
      >
        {current && <SpaceTile name={current.name} tone={spaceTone(current.color)} size="sm" />}
        <span className="max-w-60 truncate">{current?.name ?? "Spaces"}</span>
        <ChevronDown aria-hidden="true" className="size-2.5 text-fg-subtle" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // Board DeskSpaceBar names the menu "Spaces" instead of Radix's default label from the trigger.
        aria-labelledby={undefined}
        aria-label="Spaces"
        className="w-66 p-1.5"
        onCloseAutoFocus={(event) => {
          if (handingOff.current) event.preventDefault();
          handingOff.current = false;
        }}
      >
        {spaces.length > 0 && (
          <>
            <DropdownMenuRadioGroup value={current?.id ?? ""} onValueChange={onSelect}>
              {spaces.map((space) => {
                const only = space.memberCount === 1;
                return (
                  <DropdownMenuRadioItem
                    key={space.id}
                    value={space.id}
                    aria-label={`${space.name}${only ? ", private" : ""}`}
                    className="h-8 gap-2.5 rounded-inner pl-2 text-body data-[state=checked]:bg-fill-selected data-[state=checked]:font-normal data-[state=checked]:text-fg-on-popover [&_[data-slot=dropdown-menu-radio-item-indicator]_svg]:text-accent"
                  >
                    <span
                      aria-hidden="true"
                      className={cn("mx-0.5 size-3 flex-none rounded-tile", MENU_TILE[space.color])}
                    />
                    <span className="min-w-0 flex-1 truncate">{space.name}</span>
                    {only && (
                      <Lock aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
                    )}
                    <span className="flex-none font-mono text-caption text-fg-subtle">
                      {space.key}
                    </span>
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          className="h-7.5 rounded-inner px-2 text-body"
          onSelect={() => {
            handingOff.current = true;
            onNewSpace();
          }}
        >
          New Space…
        </DropdownMenuItem>
        <DropdownMenuItem
          className="h-7.5 rounded-inner px-2 text-body"
          disabled={!current}
          onSelect={() => {
            handingOff.current = true;
            onOpenSettings();
          }}
        >
          Space settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
