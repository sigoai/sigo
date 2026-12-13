// Local history tiers (ADR-0028): keep 10000 history lines (recent) in the parse engine for visible and recently visited terminals,
// and 2000 lines (background) for other background-mounted terminals so memory stays bounded with dozens of mounted terminals.
// Tiers are decided per mount in the data-channel worker and call `engine.setHistory` on change. Host daemon replays the same line count on mount (recent for visible, background for hidden).
import type { HistoryTier } from "@sigo/terminal-vt/engine";

/** Number of recently visited terminals that still keep recent history after moving to background (matches the remote mount policy). */
export const RECENT_VISITS = 8;

export class HistoryTiers {
  readonly #visible = new Set<number>();
  /** Visited terminals, most recently viewed first. */
  readonly #visits: number[] = [];
  readonly #tiers = new Map<number, HistoryTier>();

  /** Mount a terminal and return its initial tier. */
  mount(id: number, visible: boolean): HistoryTier {
    if (visible) this.#visit(id);
    const tier = this.#tierOf(id);
    this.#tiers.set(id, tier);
    return tier;
  }

  unmount(id: number): void {
    this.#visible.delete(id);
    this.#tiers.delete(id);
    const index = this.#visits.indexOf(id);
    if (index >= 0) this.#visits.splice(index, 1);
  }

  tier(id: number): HistoryTier | undefined {
    return this.#tiers.get(id);
  }

  /** Visibility changed: return terminals whose tier changed as a result (in mount order). */
  visibility(id: number, visible: boolean): Map<number, HistoryTier> {
    if (!this.#tiers.has(id)) return new Map();
    if (visible) this.#visit(id);
    else this.#visible.delete(id);
    const changes = new Map<number, HistoryTier>();
    for (const [mounted, previous] of this.#tiers) {
      const next = this.#tierOf(mounted);
      if (next === previous) continue;
      this.#tiers.set(mounted, next);
      changes.set(mounted, next);
    }
    return changes;
  }

  #visit(id: number) {
    this.#visible.add(id);
    const index = this.#visits.indexOf(id);
    if (index >= 0) this.#visits.splice(index, 1);
    this.#visits.unshift(id);
  }

  #tierOf(id: number): HistoryTier {
    if (this.#visible.has(id)) return "recent";
    const rank = this.#visits.indexOf(id);
    return rank >= 0 && rank < RECENT_VISITS ? "recent" : "background";
  }
}
