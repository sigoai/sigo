import { itemRefKey, type PaletteItem, type PaletteSection } from "@sigo/commands";
import { nodeTerminals, type LayoutSpace } from "@sigo/layout/contract";
import { tabLabel, type TabLabelTerminal } from "@sigo/terminals/contract";

import { terminalPaneNames } from "./palette-pane-names.ts";

// Inside a Space in the Command palette (ADR-0065, decision 0130, DeskPalette `inside`): the Space's terminals grouped
// by tab (`Tab 1 · main`), in tab and pane order. Rows reuse the terminal Palette items, so opening, the alternate
// open, and the action panel behave as in the Results; only the subtitle drops the computer and Space the chip names.

/** Directory facts about a terminal of the Space's core. */
export interface InsideTerminal extends TabLabelTerminal {
  readonly cwd?: string | undefined;
}

export interface SpaceTabsSource {
  readonly environmentId: string;
  readonly coreId: string;
  readonly space: LayoutSpace;
  /** Directory terminals of the Space's core, for tab labels and working directories. */
  readonly terminals: readonly InsideTerminal[];
  /** Terminal Palette items of the computer; panes whose terminal has none (finished, Scratch) are left out. */
  readonly items: ReadonlyMap<string, PaletteItem>;
  /** Host daemon home directory, shown as `~`. */
  readonly home?: string | undefined;
  readonly offline: boolean;
}

function homeRelative(path: string, home: string | undefined): string {
  if (!home) return path;
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function insideSubtitle(
  item: PaletteItem,
  terminal: InsideTerminal | undefined,
  source: SpaceTabsSource,
): string | undefined {
  const state = item.accessories?.agentState;
  const place = state ?? (terminal?.cwd && homeRelative(terminal.cwd, source.home));
  const parts = [place, source.offline ? "Offline" : undefined].filter((part): part is string =>
    Boolean(part),
  );
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** One section per tab of the Space, labelled `Tab <n> · <tab label>`, holding the terminals of its panes. */
export function spaceTabSections(source: SpaceTabsSource): PaletteSection[] {
  const { environmentId, coreId, space, terminals, items } = source;
  return space.tabs.map(({ name, root }, index) => {
    const panes = nodeTerminals(root);
    const paneNames = terminalPaneNames([root]);
    const rows = [...new Set(panes)].flatMap((address) => {
      const item = items.get(itemRefKey({ kind: "terminal", environmentId, coreId, address }));
      if (!item) return [];
      const terminal = terminals.find((entry) => entry.terminalId === address);
      const { subtitle: _omitted, subtitleTerms: _allPaneNames, ...rest } = item;
      const subtitle = insideSubtitle(item, terminal, source);
      const subtitleTerms = paneNames.get(address);
      return [{ ...rest, ...(subtitle && { subtitle }), ...(subtitleTerms && { subtitleTerms }) }];
    });
    return { label: `Tab ${index + 1} · ${tabLabel({ name, panes }, terminals)}`, items: rows };
  });
}

/**
 * Puts each tab's `Select tab <n>` shortcut on its section (DeskPalette `inside` shows `⌘1`...`⌘9`). Those shortcuts
 * act on the current Space only, so another Space's tabs show none rather than a shortcut that would do something else.
 */
export function withTabShortcuts(
  sections: readonly PaletteSection[],
  isCurrentSpace: boolean,
  shortcutOf: (tab: number) => string | undefined,
): PaletteSection[] {
  return sections.map((section, index) => {
    const shortcut = isCurrentSpace && index < 9 ? shortcutOf(index + 1) : undefined;
    return shortcut ? { ...section, shortcut: [shortcut] } : section;
  });
}
