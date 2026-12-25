import {
  type Accessor,
  cleanup,
  computed,
  effect,
  type ListRef,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import type { FilesChangeEntrySliceVm, FilesRailSliceVm } from "sigo-native";

import { List } from "../ui/index.ts";
import { changeReader, linePicks, type Pieces, scrollPlace } from "./changes-sheet.ts";
import { ChangeCounts, ChangeNote } from "./ChangesNotes.tsx";
import { DIFF_LINE_HEIGHT, DiffPiece } from "./FileDiff.tsx";
import { type FilesNavigation, peekFile } from "./files-navigation.ts";
import { CHANGE_ROW_HEIGHT, FilesChangeRow } from "./FilesRailRows.tsx";
import type { PatchPiece, PatchSelection } from "./patch-lines.ts";
import { revealRow } from "./reveal-row.ts";

/** A change with more lines than this opens only when asked for. */
const LARGE_CHANGE_LINES = 2_000;

export interface ChangesListProps {
  readonly rail: Accessor<FilesRailSliceVm>;
  readonly current: Accessor<string>;
  readonly navigation: FilesNavigation;
  /** Gives the keyboard back to the sheet, which a press on a row takes from it. */
  readonly takeKeyboard: () => void;
}

/** The changed files at the left of the Changes sheet (`DeskChanges.dc.html`). */
export function ChangesList(props: ChangesListProps) {
  const list = signal<ListRef | undefined>(undefined);
  const height = signal(0);
  const life = { opened: false, over: false };
  cleanup(() => {
    life.over = true;
  });
  effect(() => {
    const path = props.current();
    const view = list();
    const index = untracked(() => props.rail().changes.findIndex((entry) => entry.path === path));
    if (!view || index < 0) return;
    if (life.opened) {
      // A row that was pressed stays under the pointer.
      const shown = () => !life.over && view === list();
      void untracked(() => revealRow(view, index, CHANGE_ROW_HEIGHT, { height, shown }));
    } else view.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
    life.opened = true;
  });
  return (
    <View
      testID="changes-sheet-list"
      role="listbox"
      accessibilityLabel="Changed files"
      class="w-[272px] shrink-0 flex-col border-r border-line-hair"
    >
      <View class="h-[56px] shrink-0 px-[18px] flex-row items-center gap-2">
        <Text class="text-(--text-body) font-semibold text-fg select-none">Changes</Text>
        <Text class="flex-1 text-(--text-body-sm) text-fg-subtle truncate select-none">
          {`${props.rail().changesFileCount} ${props.rail().changesFileCount === 1 ? "file" : "files"}`}
        </Text>
        <ChangeCounts added={props.rail().changesAdded} removed={props.rail().changesRemoved} />
      </View>
      <View class="flex-1" onLayout={(event) => height.set(event.bounds.size.height)}>
        <List
          ref={(view) => list.set(view)}
          each={props.rail().changes}
          keyExtractor={(entry) => entry?.path ?? ""}
          estimatedItemSize={CHANGE_ROW_HEIGHT}
          contentStyle={{ paddingHorizontal: 10 }}
          class="flex-1"
        >
          {(entry) => (
            <If when={entry()}>
              {(row) => (
                <FilesChangeRow
                  item={row()}
                  selected={props.current() === row().path}
                  testIDPrefix="changes-sheet-row"
                  onPress={() => {
                    peekFile(props.rail(), row().path, props.navigation);
                    props.takeKeyboard();
                  }}
                />
              )}
            </If>
          )}
        </List>
      </View>
    </View>
  );
}

export interface ChangesBodyProps {
  readonly rail: Accessor<FilesRailSliceVm>;
  readonly current: Accessor<string>;
  /** The diff of the current file, which follows the file on disk. */
  readonly currentPatch: Accessor<string>;
  readonly navigation: FilesNavigation;
  readonly onSelect: (path: string, selection: PatchSelection | null) => void;
}

/** A row of the sheet: a piece of the lines of a file, or what stands in place of them. */
interface SheetRow {
  readonly entry: FilesChangeEntrySliceVm;
  /** Which piece of the file it is. The first one has the head of the file. */
  readonly part: number;
  readonly piece: PatchPiece | undefined;
}

/**
 * Every changed file, one under the other (`DeskChanges.dc.html`, Decision 0187). A file is read
 * once it comes near the view, and its lines are made piece by piece as they do.
 */
export function ChangesBody(props: ChangesBodyProps) {
  const wanted = signal<ReadonlySet<string>>(new Set());
  const list = signal<ListRef | undefined>(undefined);
  const reader = changeReader((path) => props.navigation.readChange(path));
  const rows = computed(() =>
    props.rail().changes.flatMap((entry): SheetRow[] => {
      const pieces = reader.piecesOf(entry.path);
      if (!pieces || pieces.length === 0) return [{ entry, part: 0, piece: undefined }];
      return pieces.map((piece, part) => ({ entry, part, piece }));
    }),
  );
  const waits = (entry: FilesChangeEntrySliceVm) =>
    entry.added + entry.removed > LARGE_CHANGE_LINES && !wanted().has(entry.path);
  const place = scrollPlace(async () => {
    const at = await list()?.measureScrollPosition();
    return at && rows()[at.index]?.entry.path;
  });

  const picks = linePicks(reader.piecesOf, (path, selection) => props.onSelect(path, selection));

  effect(() => {
    const patch = props.currentPatch();
    if (patch === "") return;
    untracked(() => {
      const entry = props.rail().changes.find(({ path }) => path === props.current());
      if (entry) reader.put(entry, patch);
    });
  });

  effect(() => {
    const path = props.current();
    const view = list();
    if (!view) return;
    const index = untracked(() => rows().findIndex(({ entry }) => entry.path === path));
    if (index >= 0 && place.moveTo(path)) view.scrollToIndex({ index, animated: false });
  });

  const followScroll = () =>
    place.scrolled((path) => peekFile(props.rail(), path, props.navigation));

  return (
    <View testID="changes-sheet-body" class="flex-1 overflow-hidden" onWheel={followScroll}>
      <List
        ref={(view) => list.set(view)}
        each={rows()}
        keyExtractor={(row) => (row ? rowKey(row) : "")}
        estimatedItemSize={400}
        class="flex-1"
      >
        {(row, index) => (
          <If when={row()}>
            {(shown) => {
              const entry = () => shown().entry;
              effect(() => {
                const now = shown();
                if (now.part > 0 || now.entry.binary || waits(now.entry)) return;
                untracked(() => reader.load(now.entry));
              });
              return (
                <View class="flex-col">
                  {shown().part === 0 && index() > 0 ? <FileHead entry={entry()} /> : null}
                  <If
                    when={shown().piece}
                    else={
                      <NoLines
                        entry={entry()}
                        waits={waits(entry())}
                        pieces={reader.piecesOf(entry().path)}
                        onShow={() => wanted.set(new Set(wanted()).add(entry().path))}
                        onRetry={() => reader.load(entry(), true)}
                      />
                    }
                  >
                    {(piece) => (
                      <DiffPiece
                        testID={`changes-sheet-diff-${rowKey(shown())}`}
                        file={entry()}
                        piece={piece()}
                        digits={digitsOf(reader.piecesOf(entry().path))}
                        picks={picks}
                      />
                    )}
                  </If>
                </View>
              );
            }}
          </If>
        )}
      </List>
    </View>
  );
}

/** The first row of a file has the key of the file. */
const rowKey = ({ entry, part }: SheetRow) => (part === 0 ? entry.path : `${entry.path}#${part}`);

/** How long the longest line number of a file is. */
function digitsOf(pieces: Pieces): number {
  // The last piece can have lines of one side only.
  const last = (side: "old" | "new") =>
    pieces?.findLast((piece) => piece[side].length > 0)?.[side].at(-1)?.number ?? 0;
  return Math.max(2, String(Math.max(last("old"), last("new"))).length);
}

function FileHead(props: { readonly entry: FilesChangeEntrySliceVm }) {
  return (
    <View
      testID={`changes-sheet-head-${props.entry.path}`}
      class="h-[52px] mt-3 px-5 flex-row items-center gap-2.5 border-t border-line-hair"
    >
      <Text
        class={`shrink-0 text-(--text-body-sm) font-semibold select-none ${props.entry.status === "D" ? "text-fg-muted line-through" : "text-fg"}`}
      >
        {props.entry.name}
      </Text>
      <ChangeCounts added={props.entry.added} removed={props.entry.removed} />
      <Text class="flex-1 text-(--text-label) text-fg-subtle truncate select-none">
        {props.entry.dir || "Folder root"}
      </Text>
    </View>
  );
}

interface NoLinesProps {
  readonly entry: FilesChangeEntrySliceVm;
  readonly waits: boolean;
  /** `null` when the file could not be read, `undefined` while it is, else none. */
  readonly pieces: Pieces;
  readonly onShow: () => void;
  readonly onRetry: () => void;
}

/** What stands in place of the lines of a file. */
function NoLines(props: NoLinesProps) {
  const id = () => props.entry.path;
  return (
    <>
      {() => {
        if (props.entry.binary) {
          return <ChangeNote text="This file has no preview. It is not text or an image." />;
        }
        if (props.waits) {
          return (
            <ChangeNote
              text="A large change."
              action={{ testID: `changes-sheet-show-${id()}`, label: "Show it", run: props.onShow }}
            />
          );
        }
        if (props.pieces === undefined) {
          return (
            <View
              role="status"
              accessibilityLabel="Reading the changes from the computer"
              class="flex-col gap-3 pl-[70px] pr-5 pt-1"
              style={{
                height:
                  Math.min(props.entry.added + props.entry.removed + 6, 40) * DIFF_LINE_HEIGHT,
              }}
            >
              <View class="h-2 w-[42%] rounded-(--radius-capsule) bg-fill-regular" />
              <View class="h-2 w-[58%] rounded-(--radius-capsule) bg-fill-regular" />
              <View class="h-2 w-[34%] rounded-(--radius-capsule) bg-fill-regular" />
            </View>
          );
        }
        if (props.pieces === null) {
          return (
            <ChangeNote
              text="This change could not be read."
              action={{
                testID: `changes-sheet-retry-${id()}`,
                label: "Try again",
                run: props.onRetry,
              }}
            />
          );
        }
        return <ChangeNote text="This change has no lines to show." />;
      }}
    </>
  );
}
