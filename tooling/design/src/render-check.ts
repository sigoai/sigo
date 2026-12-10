import type { DesignCheck } from "./check.ts";
import { RenderError, boardLoader, renderBoard } from "./render.ts";
import { FIXED_THEME, renderStates } from "./shots.ts";

/**
 * Every renderable state of every board can be expanded locally: the script runs, `renderVals()` returns an object, and `<dc-import>`
 * is found, and the first segment of each template hole is in scope. Expanding templates without a browser takes under a second for the whole repo, so this is an error.
 */
export const boardsRender: DesignCheck = {
  name: "render",
  run: ({ root, boards, selectedBoards, manifest }) => {
    const problems: string[] = [];
    const load = boardLoader(root);
    for (const board of boards) {
      if (selectedBoards && !selectedBoards.has(board.name)) continue;
      const missing = new Set<string>();
      for (const shot of renderStates(board, manifest?.entries ?? [])) {
        const state =
          shot.theme === FIXED_THEME ? shot.state : { ...shot.state, theme: shot.theme };
        try {
          for (const name of renderBoard(load, board.name, state).missing) missing.add(name);
        } catch (error) {
          if (!(error instanceof RenderError)) throw error;
          problems.push(`${board.file} (${shot.file}) failed to render: ${error.message}`);
          break;
        }
      }
      if (missing.size > 0) {
        problems.push(
          `${board.file} template references names not in scope: ${[...missing].join(", ")}; check the spelling, or return it from renderVals()`,
        );
      }
    }
    return problems;
  },
};
