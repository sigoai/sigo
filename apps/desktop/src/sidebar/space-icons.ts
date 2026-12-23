import { signal, Storage } from "nsh";
import { z } from "zod";

import type { SpaceColor, SpaceIcon, SpaceShape } from "../ui/index.ts";

const STORAGE_KEY = "sigo.space-icons";

export const SPACE_COLORS = [
  { value: "label-blue", name: "Blue" },
  { value: "label-violet", name: "Violet" },
  { value: "label-teal", name: "Teal" },
  { value: "label-gray", name: "Gray" },
] as const satisfies readonly { value: SpaceColor; name: string }[];

export const SPACE_SHAPES = [
  { value: "bottom-left", name: "Bottom left" },
  { value: "top-right", name: "Top right" },
  { value: "top-left", name: "Top left" },
  { value: "bottom-right", name: "Bottom right" },
  { value: "center", name: "Center" },
  { value: "ring", name: "Ring" },
  { value: "cross", name: "Cross" },
  { value: "rise", name: "Rise" },
] as const satisfies readonly { value: SpaceShape; name: string }[];

/** What a Space has until a person picks: the colors and the corners take turns. */
const TURN_COLORS = ["label-blue", "label-violet", "label-teal"] as const;
const TURN_SHAPES = ["bottom-left", "bottom-right", "top-right", "top-left"] as const;

export type SpaceIcons = Readonly<Record<string, SpaceIcon>>;

const storedSchema = z.record(
  z.string(),
  z.object({
    color: z.enum(SPACE_COLORS.map((color) => color.value)),
    shape: z.enum(SPACE_SHAPES.map((shape) => shape.value)),
  }),
);

const kept = signal<SpaceIcons>({});

void Storage.getItem(STORAGE_KEY)
  .then((raw) => {
    if (raw) kept.set({ ...storedSchema.parse(JSON.parse(raw)), ...kept() });
  })
  .catch(() => {
    // Every Space has the icon of its turn when nothing readable is stored.
  });

/** The icons that a person picked on this Mac, by `spaceKey`. */
export function spaceIcons(): SpaceIcons {
  return kept();
}

/**
 * `index` is the place of the Space among all of them.
 * shortcut: icons of closed Spaces stay stored, clean up if the list ever gets long.
 */
export function spaceIconOf(icons: SpaceIcons, key: string, index: number): SpaceIcon {
  return (
    icons[key] ?? {
      color: TURN_COLORS[index % TURN_COLORS.length] ?? "label-blue",
      shape: TURN_SHAPES[index % TURN_SHAPES.length] ?? "bottom-left",
    }
  );
}

export function setSpaceIcon(key: string, icon: SpaceIcon): void {
  const next = { ...kept(), [key]: icon };
  kept.set(next);
  void Storage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {
    // This run still shows the choice.
  });
}
