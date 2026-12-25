import { type Accessor, computed, effect, type ListRef, signal, Text, untracked, View } from "nsh";
import type { FilesChangeEntrySliceVm, FilesRailSliceVm } from "sigo-native";

import { List } from "../ui/index.ts";
import { changeReader, scrollPlace } from "./changes-sheet.ts";
import { ChangeCounts, ChangeNote } from "./ChangesNotes.tsx";
import { DIFF_LINE_HEIGHT, FileDiff } from "./FileDiff.tsx";
import { type FilesNavigation, peekFile } from "./files-navigation.ts";
import { FilesChangeRow } from "./FilesRailRows.tsx";
import type { PatchSelection } from "./patch-lines.ts";

/** A change with more lines than this opens only when asked for. */
const LARGE_CHANGE_LINES = 2_000;

export interface ChangesListProps {
  readonly rail: Accessor<FilesRailSliceVm>;
  readonly current: Accessor<string>;
  readonly navigation: FilesNavigation;
}

/** The changed files at the left of the Changes sheet (`DeskChanges.dc.html`). */
export function ChangesList(props: ChangesListProps) {
  const list = signal<ListRef | undefined>(undefined);
  effect(() => {
    const path = props.current();
    const index = untracked(() => props.rail().changes.findIndex((entry) => entry.path === path));
    if (index >= 0) list()?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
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
      <View class="flex-1">
        <List
          ref={(view) => list.set(view)}
          each={props.rail().changes}
          keyExtractor={(entry) => entry?.path ?? ""}
          estimatedItemSize={45}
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
                  onPress={() => peekFile(props.rail(), row().path, props.navigation)}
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

/**
 * Every changed file, one under the other (`DeskChanges.dc.html`, Decision 0187). A file is read
 * once it comes near the view.
 */
export function ChangesBody(props: ChangesBodyProps) {
  const wanted = signal<ReadonlySet<string>>(new Set());
  const list = signal<ListRef | undefined>(undefined);
  const entryOf = (path: string) => props.rail().changes.find((entry) => entry.path === path);
  const reader = changeReader((path) => props.navigation.readChange(path));
  const place = scrollPlace(async () => {
    const at = await list()?.measureScrollPosition();
    return at && props.rail().changes[at.index]?.path;
  });

  effect(() => {
    const patch = props.currentPatch();
    if (patch === "") return;
    untracked(() => {
      const entry = entryOf(props.current());
      if (entry) reader.put(entry, patch);
    });
  });

  effect(() => {
    const path = props.current();
    const view = list();
    if (!view) return;
    const index = untracked(() => props.rail().changes.findIndex((entry) => entry.path === path));
    if (index >= 0 && place.moveTo(path)) view.scrollToIndex({ index, animated: false });
  });

  const followScroll = () =>
    place.scrolled((path) => peekFile(props.rail(), path, props.navigation));

  return (
    <View testID="changes-sheet-body" class="flex-1 overflow-hidden" onWheel={followScroll}>
      <List
        ref={(view) => list.set(view)}
        each={props.rail().changes}
        keyExtractor={(entry) => entry?.path ?? ""}
        estimatedItemSize={400}
        class="flex-1"
      >
        {(entry, index) => (
          <If when={entry()}>
            {(change) => {
              // Another file that was read leaves the lines of this one alone.
              const patch = computed(() => reader.patchOf(change().path));
              effect(() => {
                const now = change();
                const large = now.added + now.removed > LARGE_CHANGE_LINES;
                if (!now.binary && (!large || wanted().has(now.path))) {
                  untracked(() => reader.load(now));
                }
              });
              return (
                <View class="flex-col">
                  {index() > 0 ? <FileHead entry={change()} /> : null}
                  <ChangeLines
                    entry={change()}
                    patch={patch()}
                    waits={
                      change().added + change().removed > LARGE_CHANGE_LINES &&
                      !wanted().has(change().path)
                    }
                    onShow={() => wanted.set(new Set(wanted()).add(change().path))}
                    onRetry={() => reader.load(change(), true)}
                    onSelect={(selection) => props.onSelect(change().path, selection)}
                  />
                </View>
              );
            }}
          </If>
        )}
      </List>
    </View>
  );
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

interface ChangeLinesProps {
  readonly entry: FilesChangeEntrySliceVm;
  readonly patch: string | null | undefined;
  readonly waits: boolean;
  readonly onShow: () => void;
  readonly onRetry: () => void;
  readonly onSelect: (selection: PatchSelection | null) => void;
}

function ChangeLines(props: ChangeLinesProps) {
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
        if (props.patch === undefined) {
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
        if (props.patch === null) {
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
        if (props.patch === "") return <ChangeNote text="This change has no lines to show." />;
        return (
          <FileDiff
            testID={`changes-sheet-diff-${id()}`}
            patch={props.patch}
            name={props.entry.name}
            fitContent
            onSelect={props.onSelect}
          />
        );
      }}
    </>
  );
}
