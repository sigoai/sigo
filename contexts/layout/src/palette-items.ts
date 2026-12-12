import type { PaletteItem } from "@sigo/commands";

// Space Palette items (ADR-0065): pure projection of a computer's last authorized layout snapshot.

/** Primary Command of a Space Palette item: show the Space in the workbench. */
export const OPEN_SPACE_COMMAND = "open-space";

export interface SpacePaletteSnapshot {
  readonly environmentId: string;
  /** Computer display name. */
  readonly computer: string;
  /** Snapshot comes from an offline computer: rows say `Offline`. */
  readonly offline: boolean;
  readonly spaces: readonly {
    readonly coreId: string;
    readonly spaceId: string;
    readonly name: string;
    /** Core name, set only when Space names collide across cores. */
    readonly core?: string | undefined;
    readonly machine?: { readonly name: string } | undefined;
  }[];
}

/** One item per Space; the subtitle names the computer (plus machine and core when needed) like the sidebar. */
export function spacePaletteItems(snapshot: SpacePaletteSnapshot): PaletteItem[] {
  const { environmentId, computer, offline } = snapshot;
  return snapshot.spaces.map((space) => {
    const context = [computer, space.machine?.name, space.core].filter((part): part is string =>
      Boolean(part),
    );
    return {
      ref: { kind: "space", environmentId, coreId: space.coreId, spaceId: space.spaceId },
      title: space.name,
      subtitle: [...context, ...(offline ? ["Offline"] : [])].join(" · "),
      ...(offline && { accessories: { offline: true } }),
      searchTerms: context,
      primaryCommand: OPEN_SPACE_COMMAND,
      enterable: true,
    };
  });
}
