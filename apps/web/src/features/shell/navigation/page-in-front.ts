import type { z } from "zod";

import type { SpaceAddress } from "../../environment/use-computer-places.ts";
import type { Place } from "../../inbox/waiting.ts";
import { workspacePage, type WorkspacePage } from "../../workspaces/workspace-pages.ts";
import type { workspaceBrowserSearchSchema } from "../../workspaces/workspaces-links.ts";

// What the page beside the navigation shows, read from its address. The Place follows from it and is kept nowhere,
// so an old link and a new one mark the same icon (decision 0227).

type WorkspaceSearch = Partial<z.infer<typeof workspaceBrowserSearchSchema>>;

/** What the page shows of a computer. */
export interface ComputerInFront {
  readonly environmentId: string;
  readonly space?: SpaceAddress | undefined;
  readonly terminal?: { readonly coreId: string; readonly terminalId: string } | undefined;
  /** The computer itself, not one of its Spaces, terminals or Bots. */
  readonly computer: boolean;
  /** One of its Bots: the ID, or `first` for the one that is not made yet. */
  readonly bot?: string | undefined;
}

export type PageInFront =
  | { readonly kind: "home" | "computers" | "explainers" }
  | { readonly kind: "workspaces"; readonly requested: string; readonly page: WorkspacePage }
  | ({ readonly kind: "computer" } & ComputerInFront);

/** The Bot that the first message makes has no ID yet. */
export const FIRST_BOT = "first";

export function pageInFront({
  params,
  search,
  list,
  focusedTerminal,
}: {
  readonly params: {
    /** Only one that names a computer. */
    readonly environmentId?: string | undefined;
    readonly coreId?: string | undefined;
    readonly terminalId?: string | undefined;
    readonly botId?: string | undefined;
  };
  readonly search: WorkspaceSearch & {
    readonly explainers?: string | undefined;
    readonly core?: string | undefined;
    readonly space?: string | undefined;
  };
  /** The route of a list, which its params do not tell: the Bots of a computer, or the computers. */
  readonly list?: "bots" | "computers" | undefined;
  readonly focusedTerminal?: string | undefined;
}): PageInFront {
  if (search.workspaces)
    return { kind: "workspaces", requested: search.workspaces, page: workspacePage(search) };
  if (search.explainers) return { kind: "explainers" };
  const { environmentId, coreId, terminalId } = params;
  if (!environmentId) return { kind: list === "computers" ? "computers" : "home" };
  const bot = params.botId ?? (list === "bots" ? FIRST_BOT : undefined);
  const terminal = coreId && terminalId ? { coreId, terminalId } : undefined;
  const space =
    !terminal && !bot && search.core && search.space
      ? { coreId: search.core, spaceId: search.space }
      : undefined;
  return {
    kind: "computer",
    environmentId,
    terminal:
      space && focusedTerminal ? { coreId: space.coreId, terminalId: focusedTerminal } : terminal,
    space,
    bot,
    computer: !terminal && !bot && !space,
  };
}

/** `/` belongs to Bots, where the mark of Sigo leads. */
export function placeOf(page: PageInFront): Place {
  switch (page.kind) {
    case "home":
      return "bots";
    case "computers":
      return "terminals";
    case "workspaces":
    case "explainers":
      return "workspaces";
    case "computer":
      return page.bot ? "bots" : "terminals";
  }
}
