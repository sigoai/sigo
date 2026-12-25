import { type Accessor, cleanup, computed, effect, signal, untracked } from "nsh";
import {
  type FilesChangeEntrySliceVm,
  type FilePeekSliceVm,
  type FilesRailSliceVm,
  SigoShell,
} from "sigo-native";

import {
  lineAt,
  type LinePick,
  type PatchPiece,
  type PatchSelection,
  pickedText,
  splitPatch,
} from "./patch-lines.ts";

/** The file at the top is opened once the scroll rests this long. */
const SCROLL_REST_MS = 150;

/**
 * Whether the open file belongs to the Changes sheet (Decision 0187): it was opened while the rail
 * listed the changes. Another tab chosen later leaves it as it is.
 */
export function watchChangesSheet(
  rail: Accessor<FilesRailSliceVm> | undefined,
  peek: Accessor<FilePeekSliceVm> | undefined,
): Accessor<boolean> {
  const opened = computed<{ readonly key: string; readonly listed: boolean }>((before) => {
    const file = peek?.();
    const key = file?.open ? `${file.source}:${file.rootHandle}:${file.path}` : "";
    if (before?.key === key) return before;
    const list = untracked(() => rail?.());
    const listed =
      file?.open === true &&
      file.source === "rail" &&
      list?.open === true &&
      list.activeTab === "changes" &&
      list.rootHandle === file.rootHandle;
    return { key, listed };
  });
  return () => opened().listed;
}

/** What an open file takes out of focus behind it (Decision 0187); the overlay dims it. */
export function behindFile(
  peek: Accessor<FilePeekSliceVm> | undefined,
  changesSheet: Accessor<boolean>,
  covered: Accessor<boolean>,
) {
  const part = computed<"nothing" | "panes" | "window">(() => {
    if (!peek?.().open || covered() || SigoShell.reduceTransparency()) return "nothing";
    return changesSheet() ? "window" : "panes";
  });
  return {
    panes: () => part() === "panes",
    window: () => part() === "window",
  };
}

/** `null` when the computer could not be asked, `undefined` while it is. */
export type Pieces = readonly PatchPiece[] | null | undefined;

interface ReadChange {
  readonly version: string;
  readonly patch: string | null | undefined;
  readonly pieces: Pieces;
}

// shortcut: a file that is not at the top is read again when its status or counts change, so an
// edit that keeps both shows once it is scrolled to. Add a version to the slice if that matters.
const versionOf = (entry: FilesChangeEntrySliceVm) =>
  `${entry.status}:${entry.added}:${entry.removed}`;

/** Reads the changes of the files that come near the view, and keeps them by path. */
export function changeReader(readChange: (path: string) => Promise<string | null>) {
  const changes = signal<ReadonlyMap<string, ReadChange>>(new Map());
  const life = { over: false };
  cleanup(() => {
    life.over = true;
  });
  const keep = (path: string, version: string, patch: string | null | undefined) => {
    const known = untracked(changes).get(path);
    // The same lines stay the same pieces, which a list has nothing to do for.
    const split = () => (typeof patch === "string" ? splitPatch(patch) : patch);
    const pieces = known?.patch === patch ? known?.pieces : split();
    changes.set(new Map(untracked(changes)).set(path, { version, patch, pieces }));
  };

  const load = async (entry: FilesChangeEntrySliceVm, again: boolean) => {
    const version = versionOf(entry);
    const known = untracked(changes).get(entry.path);
    if (!again && known?.version === version) return;
    // The old lines stay until the new ones are here.
    keep(entry.path, version, known?.patch ?? undefined);
    const patch = await readChange(entry.path).catch(() => null);
    if (life.over || untracked(changes).get(entry.path)?.version !== version) return;
    keep(entry.path, version, patch);
  };

  return {
    piecesOf: (path: string) => changes().get(path)?.pieces,
    put: (entry: FilesChangeEntrySliceVm, patch: string) =>
      keep(entry.path, versionOf(entry), patch),
    load: (entry: FilesChangeEntrySliceVm, again = false) => void load(entry, again),
  };
}

interface PickedLine {
  readonly path: string;
  readonly side: "old" | "new";
  readonly number: number;
}

/**
 * The lines picked on the line numbers of one file. A piece only knows the lines it shows, so a
 * drag or a Shift-press that goes on in another piece is followed here.
 */
export function linePicks(
  piecesOf: (path: string) => Pieces,
  onSelect: (path: string, selection: PatchSelection | null) => void,
) {
  const picked = signal<(LinePick & { readonly path: string; readonly pieces: Pieces }) | null>(
    null,
  );
  const press = {
    held: false,
    /** The line the picked ones start from, and the one before this press. */
    from: null as PickedLine | null,
    before: null as PickedLine | null,
  };
  const pick = (path: string, side: "old" | "new", from: number, to: number) => {
    const lines = { side, start: Math.min(from, to), end: Math.max(from, to) };
    const now = untracked(picked);
    if (
      now?.path === path &&
      now.side === side &&
      now.start === lines.start &&
      now.end === lines.end
    ) {
      return;
    }
    const pieces = untracked(() => piecesOf(path));
    picked.set({ ...lines, path, pieces });
    onSelect(path, pickedText(pieces ?? [], lines));
  };
  const pickTo = (path: string, piece: PatchPiece, row: number) => {
    const { from } = press;
    if (from?.path !== path) return;
    const number = lineAt(piece, from.side, row);
    if (number !== undefined) pick(path, from.side, from.number, number);
  };
  effect(() => {
    const now = picked();
    // Other lines have these numbers now.
    if (!now || piecesOf(now.path) === now.pieces) return;
    press.from = null;
    picked.set(null);
    onSelect(now.path, null);
  });
  return {
    of: (path: string): LinePick | null => {
      const now = picked();
      return now?.path === path ? now : null;
    },
    /** A piece picked these lines of its own. */
    pressed: (path: string, { side, start, end }: LinePick) => {
      if (!press.held) press.before = press.from;
      press.held = true;
      if (start === end) press.from = { path, side, number: start };
      pick(path, side, start, end);
    },
    /** The pointer is over a row of a piece. */
    moved: (path: string, piece: PatchPiece, row: number, down: boolean) => {
      if (!down) press.held = false;
      if (press.held) pickTo(path, piece, row);
    },
    released: (path: string, piece: PatchPiece, row: number, shift: boolean) => {
      if (!press.held) return;
      press.held = false;
      if (shift && press.before?.path === path) press.from = press.before;
      pickTo(path, piece, row);
    },
  };
}

export type LinePicks = ReturnType<typeof linePicks>;

/** Keeps the file at the top of the view and the open file the same, whichever moved. */
export function scrollPlace(fileAtTop: () => Promise<string | null | undefined>) {
  const place = {
    top: "",
    byHand: false,
    rest: undefined as ReturnType<typeof setTimeout> | undefined,
  };
  cleanup(() => {
    place.byHand = false;
    clearTimeout(place.rest);
  });
  const settle = async (open: (path: string) => void) => {
    const path = await fileAtTop();
    if (!place.byHand || !path || path === place.top) return;
    place.top = path;
    open(path);
  };
  return {
    /** Whether the view has to scroll to show `path`. */
    moveTo: (path: string) => {
      if (path === place.top) return false;
      place.top = path;
      place.byHand = false;
      clearTimeout(place.rest);
      return true;
    },
    /** A person scrolled: the file at the top is opened when the scroll rests. */
    scrolled: (open: (path: string) => void) => {
      place.byHand = true;
      clearTimeout(place.rest);
      place.rest = setTimeout(() => void settle(open), SCROLL_REST_MS);
    },
  };
}
