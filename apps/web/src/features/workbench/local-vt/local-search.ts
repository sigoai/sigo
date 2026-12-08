// Terminal search on local VT (ADR-0028, SIGO-287): keywords are handled by libghostty in the parse worker (including SIGO-239 case-sensitivity)
// to search the screen and local scrollback; the view continues managing the current item, highlights, and scroll-into-view.
//
// Coordinates: the engine returns full-buffer coordinates (0 is the oldest history line), matching view row numbers (history 0..length-1 followed by screen rows).
// New output only pushes top screen rows into history without renumbering existing rows, so results remain aligned across subsequent frames; the view debounces re-searches on output (200 ms) to follow rewrites.
// When synchronized output is active, the SAB lags behind the terminal, so results are marked pending until the screen catches up.
import type { TerminalSearchOutcome, TerminalViewHost } from "@sigo/terminal-view";

import { LOCAL_SEARCH_LIMIT } from "./channel-protocol.ts";
import type { LocalMount } from "./local-channel.ts";
import type { ScreenModel } from "./screen-model.ts";

const PENDING: TerminalSearchOutcome = { total: 0, matches: [], status: "pending" };

export function localSearchHost(
  mount: Pick<LocalMount, "search">,
  model: () => ScreenModel | undefined,
): TerminalViewHost {
  return {
    searchAvailable: () => model() !== undefined,
    async search(query, options, signal) {
      const screen = model();
      // An empty query is a cleanup request when closing the view: nothing to release locally.
      if (!query || !screen) return null;
      const buffer = screen.screenStamp().buffer;
      const found = await mount.search(query, {
        caseSensitive: options?.caseSensitive ?? false,
        limit: LOCAL_SEARCH_LIMIT,
      });
      if (signal?.aborted) return null;
      if (found.held) return PENDING;
      screen.catchUp();
      // Parse worker was recreated with a new screen buffer: coordinates belong to the old terminal, wait for the new screen.
      if (screen.screenStamp().buffer !== buffer) return PENDING;
      return {
        total: found.total,
        matches: found.matches.map(({ start, end }) => ({
          start: { row: start.y, col: start.x },
          end: { row: end.y, col: end.x },
          rectangle: false,
        })),
      };
    },
  };
}
