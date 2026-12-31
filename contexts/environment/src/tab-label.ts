import type { ProjectedTerminalProgram } from "./environment-stream-contract.ts";
import { shownTitle } from "./shown-title.ts";

// Tab display label: matches the `label()` rules in herdr-app `defaults/mods/tabs/main.js`.
// Use the custom name if set; when unnamed (or named after the program), follow the lead pane:
// show the agent's live title if informative, otherwise show the program name, or `Terminal` if unrecognized.

/** Terminal facts needed by the tab bar; terminals missing from the directory are treated as having no program or title. */
export interface TabLabelTerminal {
  terminalId: string;
  title: string;
  program?: ProjectedTerminalProgram | undefined;
}

const UNNAMED_SESSION_TITLES = new Set([
  "claude code",
  "antigravity",
  "antigravity cli",
  "agy",
  "new conversation",
]);

/** Strip leading status symbols while preserving leading brackets or quotes (herdr-app agents/tabs mod `clean`). */
function clean(title: string): string {
  return title
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "")
    .replace(/^\[ [!.] \] /, "")
    .trim();
}

function looksLikePath(title: string): boolean {
  return /^[~/]|^[A-Za-z]:\\/.test(title.replace(/^[^\p{L}\p{N}~/]+/u, ""));
}

/** Whether `live` starts with a shell `user@host` token without rejecting scoped packages (`@sigo/layout`) or handles (`@alice`). */
function looksLikeUserAtHost(live: string): boolean {
  const first = live.trimStart().split(/\s+/u, 1)[0] ?? "";
  const at = first.indexOf("@");
  if (at <= 0 || at === first.length - 1) return false;
  const user = first.slice(0, at);
  const host = first.slice(at + 1);
  return /^[A-Za-z0-9_.-]+$/.test(user) && /^[A-Za-z0-9_-]/.test(host);
}

/**
 * Whether a shown title is only an agent's default name or an inherited shell title.
 * Matches `crates/herdr-client/src/tab_label.rs:is_unnamed_session`.
 */
export function isUnnamedSession(shown: string): boolean {
  const live = clean(shown);
  if (live === "" || looksLikePath(shown) || looksLikeUserAtHost(live)) {
    return true;
  }
  return UNNAMED_SESSION_TITLES.has(live.toLowerCase());
}

/** Lead pane terminal of a tab: the first one reported by an agent, or the first pane if none. */
function leadTerminal(
  panes: readonly string[],
  terminals: readonly TabLabelTerminal[],
): TabLabelTerminal | undefined {
  const shown = panes.map(
    (terminalId) =>
      terminals.find((terminal) => terminal.terminalId === terminalId) ?? { terminalId, title: "" },
  );
  return shown.find((pane) => pane.program?.agent) ?? shown[0];
}

/**
 * Tab display label. `panes` holds the terminal addresses in the tab (in layout order from `nodeTerminals`),
 * and `terminals` is the directory of the same core. When `zoomed` is true (a pane is zoomed in this tab),
 * append ` Z` matching herdr-app; zoom in Sigo is window-local state, so only the active tab can be zoomed.
 */
export function tabLabel(
  tab: { name?: string | null | undefined; panes: readonly string[] },
  terminals: readonly TabLabelTerminal[],
  zoomed = false,
): string {
  // Match herdr-app's raw string check: non-empty means named, compared verbatim against the program name.
  const name = tab.name ?? "";
  const named = name !== "";
  const lead = leadTerminal(tab.panes, terminals);
  const program = lead?.program;
  const base = named ? name : (program?.name ?? "Terminal");
  let label = base;
  if (lead && program?.agent && (!named || name === program.name)) {
    const title = shownTitle(lead.title);
    const live = clean(title);
    const telling =
      live !== "" &&
      live !== lead.terminalId &&
      live !== program.name &&
      !isUnnamedSession(title) &&
      live.toLowerCase() !== program.key;
    if (telling) label = live;
  }
  return zoomed ? `${label} Z` : label;
}
