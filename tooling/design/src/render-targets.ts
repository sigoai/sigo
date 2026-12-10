import { readBoards } from "./boards.ts";
import { readManifest } from "./manifest.ts";
import type { RenderTarget } from "./render-shots.ts";
import { FIXED_THEME, customShot, renderStates } from "./shots.ts";

export type RenderSelection = {
  boards: string[];
  state: Record<string, string>;
  theme: string | undefined;
};

/** Thrown for a selection that names unknown boards, axes, or values; the message is shown to the user as-is. */
export class RenderSelectionError extends Error {
  override name = "RenderSelectionError";
}

/**
 * Board x state x theme targets for `render` and `render-twice`. Without boards, every board; without `--state`, every state
 * recorded in the manifest (default state for boards without records); `--theme` narrows to one theme.
 */
export function selectRenderTargets(root: string, selection: RenderSelection): RenderTarget[] {
  const read = readManifest(root);
  if (!read.ok) throw new RenderSelectionError(read.problems.join("\n"));
  const { boards } = readBoards(root);
  const unknown = selection.boards.filter((name) => !boards.some((board) => board.name === name));
  if (unknown.length > 0) throw new RenderSelectionError(`No such boards: ${unknown.join(", ")}`);
  const chosen =
    selection.boards.length > 0
      ? boards.filter((board) => selection.boards.includes(board.name))
      : boards;
  const custom = Object.keys(selection.state).length > 0;
  if (custom && chosen.length !== 1)
    throw new RenderSelectionError("--state can only be used with one board");
  const { theme } = selection;
  return chosen.flatMap((board) => {
    for (const [axis, value] of Object.entries(selection.state)) {
      const known = board.axes.find((item) => item.name === axis);
      if (!known)
        throw new RenderSelectionError(
          `${board.name} has no state axis ${axis}: ${board.axes.map((item) => item.name).join(", ")}`,
        );
      if (!known.options.includes(value))
        throw new RenderSelectionError(
          `${board.name} ${axis} has no value ${value}: ${known.options.join(", ")}`,
        );
    }
    const themes = theme ? [theme] : board.themes.length > 0 ? board.themes : [FIXED_THEME];
    const shots = custom
      ? themes.map((item) => customShot(selection.state, item))
      : renderStates(board, read.manifest.entries).filter((shot) => !theme || shot.theme === theme);
    return shots.map((shot) => ({ board, shot }));
  });
}

/**
 * Parses `[board...] [--state axis=value]... [--theme theme] [--out dir]`, plus `--root dir` when `allowRoot` is set.
 * Throws `RenderSelectionError` for malformed arguments.
 */
export function parseRenderArgs(
  args: string[],
  usage: string,
  options: { allowRoot?: boolean } = {},
): RenderSelection & { out: string | undefined; root: string | undefined } {
  const boards: string[] = [];
  const state: Record<string, string> = {};
  let theme: string | undefined;
  let out: string | undefined;
  let root: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined || arg === "--") continue;
    if (!arg.startsWith("--")) {
      boards.push(arg);
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new RenderSelectionError(`${arg} is missing a value. ${usage}`);
    index += 1;
    if (arg === "--state") {
      const [axis, ...rest] = value.split("=");
      if (!axis || rest.length === 0)
        throw new RenderSelectionError(`--state must be written as axis=value: ${value}`);
      state[axis] = rest.join("=");
    } else if (arg === "--theme") theme = value;
    else if (arg === "--out") out = value;
    else if (arg === "--root" && options.allowRoot) root = value;
    else throw new RenderSelectionError(`Unknown argument ${arg}. ${usage}`);
  }
  return { boards, state, theme, out, root };
}
