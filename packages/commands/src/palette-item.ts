import type { ItemKind, ItemRef } from "./item-ref.ts";
import type { TextMatchTier, WordMatch } from "./matching.ts";
import type { PaletteItemStatus } from "./ranking.ts";

/** Pre-scored match from a full-text search engine (FTS5 / MiniSearch) used when title matching misses. */
export interface PaletteFallbackMatch {
  readonly tier: TextMatchTier;
  readonly score: number;
}

/** A label that an item carries, with its color token. */
export interface PaletteItemLabel {
  readonly name: string;
  readonly color: string;
}

/** Extra row information shown beside a Palette item's title. */
export interface PaletteItemAccessories {
  /** Canonical agent state (`Needs you`, `In progress`, `Done`, `Idle`, `Error`). */
  readonly agentState?: PaletteItemStatus;
  /** Item comes from an offline computer's last authorized snapshot. */
  readonly offline?: boolean;
  /** Effective shortcut labels for the item's primary Command. */
  readonly shortcut?: readonly string[];
  /** Parent context displayed before the item's searchable title. */
  readonly parent?: { readonly title: string; readonly identifier: string | null };
  /** Label color token and open Task count, rendered as metadata outside matching. */
  readonly label?: { readonly color: string; readonly openCount: number };
  /** Why the item's primary Command cannot run now (for example `Computer offline`); the row is disabled. */
  readonly unavailable?: string;
}

/** Anything the Command palette can find (ADR-0065); projected by the owning context. */
export interface PaletteItem {
  readonly ref: ItemRef;
  readonly title: string;
  readonly subtitle?: string;
  readonly accessories?: PaletteItemAccessories;
  /** Text the matcher searches besides the title (for example computer or Space name). */
  readonly searchTerms: readonly string[];
  /** Matches by whole words of the title and these labels instead. A row shows the labels it was found by. */
  readonly wordMatch?: WordMatch<PaletteItemLabel>;
  /** Alternate labels that lead the subtitle only when they supply the best match. */
  readonly subtitleTerms?: readonly string[];
  /** Optional fallback tier and relevance score for full-text body hits when title matching returns null. */
  readonly fallbackMatch?: PaletteFallbackMatch | undefined;
  /** Id of the Command that `Enter` runs on this item. */
  readonly primaryCommand: string;
  /**
   * Id of the Command that opens this item in another place (new window, right pane) with `Cmd+Enter`.
   * Shown only while that Command is available for the item; never falls back to the primary Command.
   */
  readonly alternateCommand?: string;
  /** Whether `Tab` can go inside this item (for example a Space's tabs and terminals). */
  readonly enterable: boolean;
}

/**
 * Narrows what the palette lists: a kind of Palette item, or a container item
 * such as a Space. The palette's back stack is a stack of Scopes.
 */
export type Scope =
  | { readonly kind: "items"; readonly itemKind: ItemKind }
  | { readonly kind: "inside"; readonly container: ItemRef };
