import { type Accessor, cleanup, computed, signal, untracked } from "nsh";
import {
  type FilesChangeEntrySliceVm,
  type FilePeekSliceVm,
  type FilesRailSliceVm,
  SigoShell,
} from "sigo-native";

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

interface ReadChange {
  readonly version: string;
  /** `null` when the computer could not be asked, `undefined` while it is. */
  readonly patch: string | null | undefined;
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
  const keep = (path: string, change: ReadChange) =>
    changes.set(new Map(untracked(changes)).set(path, change));

  const load = async (entry: FilesChangeEntrySliceVm, again: boolean) => {
    const version = versionOf(entry);
    const known = untracked(changes).get(entry.path);
    if (!again && known?.version === version) return;
    // The old lines stay until the new ones are here.
    keep(entry.path, { version, patch: known?.patch ?? undefined });
    const patch = await readChange(entry.path).catch(() => null);
    if (life.over || untracked(changes).get(entry.path)?.version !== version) return;
    keep(entry.path, { version, patch });
  };

  return {
    patchOf: (path: string) => changes().get(path)?.patch,
    put: (entry: FilesChangeEntrySliceVm, patch: string) =>
      keep(entry.path, { version: versionOf(entry), patch }),
    load: (entry: FilesChangeEntrySliceVm, again = false) => void load(entry, again),
  };
}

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
