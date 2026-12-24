import { computerSpaces } from "@sigo/layout/client";
import { nodeTerminals } from "@sigo/layout/contract";
import { z } from "zod";

import type { ComputerLayouts } from "./layout-watch.ts";

// What this browser keeps of the Spaces of a computer for the time it is out of reach. Only what the
// sidebar and the Space page show: folders, file paths, pane titles and fields that this version does
// not know stay on the computer.

const seenSpaceSchema = z.object({
  spaceId: z.string(),
  name: z.string(),
  branch: z.string(),
  behind: z.number().optional(),
  /** A worktree under the Space of its main checkout. */
  nested: z.boolean(),
  /** Terminals in the order of its tabs and panes. */
  terminals: z.array(z.string()),
});
export type SeenSpace = z.infer<typeof seenSpaceSchema>;

/** Spaces by core id, in the order of the sidebar. */
export const seenSpacesSchema = z.record(z.string(), z.array(seenSpaceSchema));
export type SeenSpaces = z.infer<typeof seenSpacesSchema>;

export function seenSpaces(layouts: ComputerLayouts): SeenSpaces {
  return Object.fromEntries(
    Object.entries(layouts).map(([coreId, layout]) => {
      const core = { coreId, name: "", freshness: "fresh" as const, terminals: [] };
      const documents = new Map(layout.value?.spaces.map((space) => [space.id, space]));
      const rows = computerSpaces([core], [layout]).map((space): SeenSpace => {
        const tabs = documents.get(space.spaceId)?.tabs ?? [];
        const kept: SeenSpace = {
          spaceId: space.spaceId,
          name: space.name,
          branch: space.repository?.branch ?? "",
          nested: space.nested,
          terminals: Array.from(
            new Set(tabs.flatMap(({ root }) => Array.from(nodeTerminals(root)))),
          ),
        };
        if (space.repository?.behind) kept.behind = space.repository.behind;
        return kept;
      });
      return [coreId, rows];
    }),
  );
}
