import type { FilesRailSliceVm } from "sigo-native";

/** Where a key moves the selection in the list of the Files rail. */
export type FileMove = "next" | "previous" | "first" | "last" | "in" | "out";

/** What a key asks for in the Files list and in File Peek. */
export type FileKey =
  | { readonly kind: "move"; readonly to: FileMove }
  | { readonly kind: "find"; readonly text: string }
  | { readonly kind: "openAsPane" | "togglePeek" | "copyPath" | "rowMenu" | "filter" | "escape" };

/** The part of an NSH `KeyEvent` that names a key. */
export interface FileKeyPress {
  readonly key: string;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly modifiers: {
    readonly control: boolean;
    readonly alt: boolean;
    readonly shift: boolean;
    readonly platform: boolean;
  };
}

const MOVES: Readonly<Record<string, FileMove>> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Home: "first",
  End: "last",
  ArrowRight: "in",
  ArrowLeft: "out",
};

const COMMANDS: Readonly<Record<string, "openAsPane" | "togglePeek" | "filter" | "escape">> = {
  Enter: "openAsPane",
  " ": "togglePeek",
  "/": "filter",
  Escape: "escape",
};

/** Keys that would otherwise scroll the list or the file under it. */
export const FILE_PEEK_KEYS = [
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "enter",
  "space",
  "mod+alt+c",
] as const;
export const FILES_LIST_KEYS = [...FILE_PEEK_KEYS, "/", "shift+f10"] as const;

export function readFileKey(press: FileKeyPress): FileKey | null {
  if (press.isComposing) return null;
  const { control, alt, shift, platform } = press.modifiers;
  if (control || alt || platform) {
    const copies = alt && !shift && control !== platform && press.key.toLowerCase() === "c";
    return copies && !press.repeat ? { kind: "copyPath" } : null;
  }
  const to = MOVES[press.key];
  if (to) return { kind: "move", to };
  if (press.repeat) return null;
  if (press.key === "F10") return shift ? { kind: "rowMenu" } : null;
  const command = COMMANDS[press.key];
  if (command) return { kind: command };
  return /^.$/u.test(press.key) ? { kind: "find", text: press.key } : null;
}

/** One row of the list that shows now: the tree, or the changed files. */
export interface FileRow {
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly isDirectory: boolean;
  readonly expanded: boolean;
  /** A deleted or binary file has nothing to show in a pane. The tree does not know which are binary. */
  readonly canOpenAsPane: boolean;
}

export function listedRows(slice: FilesRailSliceVm): readonly FileRow[] {
  if (slice.activeTab !== "changes") {
    return slice.entries.map((entry) => ({
      path: entry.path,
      name: entry.name,
      depth: entry.depth,
      isDirectory: entry.directory !== null,
      expanded: entry.directory?.expanded ?? false,
      canOpenAsPane: entry.directory === null,
    }));
  }
  return slice.changes.map((change) => ({
    path: change.path,
    name: change.name,
    depth: 0,
    isDirectory: false,
    expanded: false,
    canOpenAsPane: change.status !== "D" && !change.binary,
  }));
}

export type MoveResult =
  | { readonly select: FileRow }
  | { readonly toggle: FileRow }
  | { readonly stay: true };

/** `in` and `out` open and close a folder before they leave it, as in Finder's list view. */
export function resolveMove(
  rows: readonly FileRow[],
  selectedPath: string | null | undefined,
  to: FileMove,
): MoveResult {
  const index = rows.findIndex((row) => row.path === selectedPath);
  const row = rows[index];
  const select = (target: FileRow | undefined): MoveResult =>
    target && target !== row ? { select: target } : { stay: true };
  switch (to) {
    case "first":
      return select(rows[0]);
    case "last":
      return select(rows.at(-1));
    case "next":
      return select(rows[index + 1]);
    case "previous":
      return select(rows[Math.max(0, index - 1)]);
    case "in": {
      if (!row?.isDirectory) return { stay: true };
      if (!row.expanded) return { toggle: row };
      const child = rows[index + 1];
      return select(child && child.depth > row.depth ? child : undefined);
    }
    case "out":
      if (!row) return { stay: true };
      if (row.isDirectory && row.expanded) return { toggle: row };
      return select(rows.slice(0, index).findLast((above) => above.depth < row.depth));
  }
}

/** Letters typed within this time of each other look for one name. */
const FIND_PAUSE_MS = 500;

/** Finds the next row whose name starts with the letters typed so far. */
export function createRowFinder() {
  let typed = "";
  let repeated = true;
  let typedAt = Number.NEGATIVE_INFINITY;
  return (
    rows: readonly FileRow[],
    selectedPath: string | null | undefined,
    text: string,
    timestamp: number,
  ): FileRow | undefined => {
    const letter = text.toLowerCase();
    const fresh = timestamp - typedAt > FIND_PAUSE_MS;
    // The same letter again goes to the next name that starts with it.
    repeated = fresh || (repeated && typed.endsWith(letter));
    typed = fresh ? letter : typed + letter;
    typedAt = timestamp;
    const query = repeated ? letter : typed;
    const index = rows.findIndex((row) => row.path === selectedPath);
    const from = repeated ? index + 1 : Math.max(0, index);
    return [...rows.slice(from), ...rows.slice(0, from)].find((row) =>
      row.name.toLowerCase().startsWith(query),
    );
  };
}
