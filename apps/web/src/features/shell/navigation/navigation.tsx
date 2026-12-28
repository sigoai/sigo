import { Link } from "@tanstack/react-router";
import { Bot, Layers, SquareTerminal, type LucideIcon } from "lucide-react";

import { cn, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../ui/index.ts";
import { SigoMark } from "../../account/brand-icons.tsx";
import type { Place } from "../../inbox/waiting.ts";
import { ownPageOnly } from "../sidebar/sidebar-row.ts";
import { AccountMenu } from "./account-menu.tsx";
import { navigationItemClass } from "./navigation-item.ts";
import type { usePlacePages } from "./use-place-pages.ts";

const PLACES: readonly {
  readonly place: Place;
  readonly name: string;
  readonly icon: LucideIcon;
}[] = [
  { place: "bots", name: "Bots", icon: Bot },
  { place: "terminals", name: "Terminals", icon: SquareTerminal },
  { place: "workspaces", name: "Workspaces", icon: Layers },
];

function placeLabel(name: string, count: number): string {
  if (count === 0) return name;
  return `${name}, ${count} ${count === 1 ? "needs" : "need"} you`;
}

/**
 * Three places at the left edge, always in view, each with what waits there (DeskNavigation, decision 0227). The mark
 * of Sigo stands where Desktop has the window controls.
 */
export function Navigation({
  service,
  current,
  counts,
  links,
}: {
  service: URL;
  current: Place;
  counts: Readonly<Record<Place, number>>;
  links: ReturnType<typeof usePlacePages>;
}) {
  return (
    <nav aria-label="Main" className="workbench-navigation">
      <Link
        to="/"
        search={{}}
        aria-label="Sigo, Bots"
        title="Sigo"
        activeOptions={ownPageOnly}
        // The icon of the place shows what is in front, not the mark.
        className={cn(
          navigationItemClass,
          "workbench-mark aria-[current=page]:bg-transparent hover:aria-[current=page]:bg-fill-hover",
        )}
      >
        <SigoMark />
      </Link>
      <TooltipProvider>
        {PLACES.map(({ place, name, icon: Icon }) => {
          const count = counts[place];
          return (
            <Tooltip key={place}>
              <TooltipTrigger asChild>
                <Link
                  {...links[place]}
                  data-place={place}
                  aria-label={placeLabel(name, count)}
                  activeOptions={ownPageOnly}
                  aria-current={place === current ? "page" : undefined}
                  className={navigationItemClass}
                >
                  <Icon aria-hidden="true" strokeWidth={1.7} className="size-5" />
                  {count > 0 && (
                    <span
                      aria-hidden="true"
                      data-slot="place-count"
                      className="absolute top-0.5 left-6.75 grid h-4 min-w-4 place-items-center rounded-capsule bg-status-attention px-1 text-caption font-semibold text-fg-on-danger tabular-nums ring-2 ring-surface-ground"
                    >
                      {count}
                    </span>
                  )}
                </Link>
              </TooltipTrigger>
              <TooltipContent
                side="right"
                sideOffset={6}
                showArrow={false}
                className="rounded-inner border-0 px-2 py-1 leading-4 shadow-none"
              >
                {name}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </TooltipProvider>
      <span className="flex-1" />
      <AccountMenu service={service} />
    </nav>
  );
}
