/**
 * Section registry for the developer HUD overlay (shared skeleton introduced in SIGO-176). React-free.
 *
 * Future tickets add content to the panel solely via `registerDevHudSection` without creating separate panels:
 *
 * ```ts
 * registerDevHudSection({
 *   id: "channel",
 *   title: "Data channel",
 *   order: 0,
 *   rows: () => [{ label: "Connections", value: `${channel.open}` }],
 * });
 * ```
 *
 * When the panel is open, each section's `rows()` is called every 250ms, so `rows()` must be cheap and
 * side-effect-free. When closed, `rows()` is never called; registration itself has no overhead, so callers
 * can register at module load or connection setup and unregister with the returned cleanup function.
 */

export interface DevHudRow {
  readonly label: string;
  readonly value: string;
}

export interface DevHudSection {
  /** Unique identifier; re-registering the same id replaces the previous section. */
  readonly id: string;
  readonly title: string;
  /** Sort ascending; built-in sections: key latency 10, long frames 20. Defaults to 100. */
  readonly order?: number;
  /** `label` values must be unique within a section. */
  readonly rows: () => readonly DevHudRow[];
}

const sections = new Map<string, DevHudSection>();

export function registerDevHudSection(section: DevHudSection): () => void {
  sections.set(section.id, section);
  return () => {
    if (sections.get(section.id) === section) sections.delete(section.id);
  };
}

/** Sorts current sections by `order` and evaluates each section's rows on demand. */
export function readDevHudSections() {
  return [...sections.values()]
    .sort((left, right) => (left.order ?? 100) - (right.order ?? 100))
    .map((section) => ({ id: section.id, title: section.title, rows: section.rows() }));
}
