import { type Accessor, cleanup, effect, type InputRef, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { FilesRailSliceVm } from "sigo-native";

import { Button, Icon, IconButton } from "../ui/index.ts";
import { ChangeCounts } from "./ChangesNotes.tsx";
import { formatFileCount } from "./file-helpers.ts";

export interface FilesRailHeaderProps {
  readonly slice: Accessor<FilesRailSliceVm>;
  readonly isFilesTab: Accessor<boolean>;
  readonly isChangesTab: Accessor<boolean>;
  readonly filterOpen: Accessor<boolean>;
  readonly onSelectTab: (tab: "files" | "changes") => void;
  readonly onToggleFilter: () => void;
  readonly onFilterChange: (query: string) => void;
  readonly onCloseFilter: () => void;
  readonly filterRef: (input: InputRef) => void;
  readonly onTogglePin: () => void;
  readonly onRetry: () => void;
}

export function FilesRailHeader(props: FilesRailHeaderProps) {
  const filterFocused = signal(false);
  const composing = signal(false);
  // AppKit's field editor takes Escape before a view hears it. An input method cancels with it.
  effect(() => {
    if (!filterFocused() || composing()) return;
    cleanup(keymap.bind("escape", props.onCloseFilter, { when: "always", forFocus: true }));
  });
  const matches = () => {
    const slice = props.slice();
    return slice.filterQuery.trim().length > 0 ? (slice.filterTotalMatches ?? null) : null;
  };

  return (
    <>
      <View
        testID="files-rail-header"
        class="h-[44px] shrink-0 flex-row items-center pl-[3px] pr-0.5"
      >
        <View
          role="tablist"
          accessibilityLabel="Right rail view"
          class="flex-row items-center gap-0.5"
        >
          <View
            testID="files-tab-files"
            role="tab"
            accessibilityLabel="Files"
            accessibilityState={{ selected: props.isFilesTab() }}
            class="h-[28px] px-[9px] flex-row items-center gap-1.5 rounded-(--radius-row) hover:bg-fill-hover cursor-default select-none"
            onPress={() => props.onSelectTab("files")}
          >
            <Icon name="file" size="sm" tone={props.isFilesTab() ? "default" : "muted"} />
            <Text
              class={
                props.isFilesTab()
                  ? "text-(--text-body) font-medium text-fg select-none"
                  : "text-(--text-body) text-fg-muted select-none"
              }
            >
              Files
            </Text>
          </View>

          <View
            testID="files-tab-changes"
            role="tab"
            accessibilityLabel={`Changes, ${formatFileCount(props.slice().changesFileCount)}`}
            accessibilityState={{ selected: props.isChangesTab() }}
            class="h-[28px] px-[9px] flex-row items-center gap-1.5 rounded-(--radius-row) hover:bg-fill-hover cursor-default select-none"
            onPress={() => props.onSelectTab("changes")}
          >
            <Icon name="git-branch" size="sm" tone={props.isChangesTab() ? "default" : "muted"} />
            <Text
              class={
                props.isChangesTab()
                  ? "text-(--text-body) font-medium text-fg select-none"
                  : "text-(--text-body) text-fg-muted select-none"
              }
            >
              Changes
            </Text>
            {() =>
              props.slice().changesFileCount > 0 ? (
                <Text
                  testID="files-changes-count"
                  class="text-(--text-label) text-fg-subtle tabular-nums select-none"
                >
                  {`${props.slice().changesFileCount}`}
                </Text>
              ) : null
            }
          </View>
        </View>
        <View class="flex-1" />
        <IconButton
          testID="files-filter-toggle"
          icon="search"
          iconSize="md"
          tone="subtle"
          selected={props.filterOpen()}
          accessibilityLabel="Filter files"
          onPress={props.onToggleFilter}
        />
        <IconButton
          testID="files-pin-toggle"
          icon={props.slice().pinned ? "pin-off" : "pin"}
          iconSize="md"
          tone="subtle"
          selected={props.slice().pinned}
          accessibilityLabel="Keep this folder"
          onPress={props.onTogglePin}
        />
      </View>

      <View
        testID="files-rail-root-row"
        class="h-[28px] shrink-0 flex-row items-center gap-1.5 pl-3 pr-2"
      >
        <Text class="max-w-[130px] text-(--text-body) font-semibold text-fg truncate select-none">
          {() => props.slice().rootName || "Files"}
        </Text>
        <Text class="flex-1 text-(--text-label) text-fg-subtle truncate select-none">
          {() => props.slice().rootDetail}
        </Text>
        {() =>
          props.isChangesTab() && props.slice().changesFileCount > 0 ? (
            <ChangeCounts
              testID="files-changes-lines"
              tooltip="Compared with the last commit"
              added={props.slice().changesAdded}
              removed={props.slice().changesRemoved}
            />
          ) : null
        }
      </View>

      {/* `If` keeps the field while its text changes; a ternary builds a new one for each key. */}
      <If when={props.filterOpen()}>
        <View
          testID="files-filter-bar"
          class="h-[30px] shrink-0 mt-1 mb-1.5 ml-2 px-2.5 flex-row items-center gap-2 rounded-(--radius-capsule) bg-fill-regular border border-line-well-focus"
        >
          <Icon name="search" size="xs" tone="subtle" />
          <Input
            ref={props.filterRef}
            testID="files-filter-input"
            autoFocus
            submitBehavior="submit"
            onFocus={() => filterFocused.set(true)}
            onBlur={() => filterFocused.set(false)}
            onCompositionChange={(event) => composing.set(event.composing)}
            accessibilityLabel="Filter files"
            placeholder="Filter files..."
            value={props.slice().filterQuery}
            onChange={(event) => props.onFilterChange(event.value)}
            class="flex-1 bg-transparent text-(--text-body-sm) text-fg"
          />
          {() => {
            const count = matches();
            return count === null ? null : (
              <Text
                testID="files-filter-count"
                class="shrink-0 text-(--text-label) text-fg-subtle select-none"
              >
                {formatFileCount(count)}
              </Text>
            );
          }}
        </View>
      </If>

      {() =>
        props.filterOpen() && matches() !== null && props.slice().filterTruncated ? (
          <Text
            testID="files-filter-truncated"
            role="status"
            class="shrink-0 px-3 pb-1.5 text-(--text-label) text-fg-subtle select-none"
          >
            {`Showing the first ${props.slice().filterLimit.toLocaleString("en-US")}`}
          </Text>
        ) : null
      }

      {() =>
        props.slice().error && !props.slice().offline ? (
          <View
            testID="files-error-notice"
            role="alert"
            accessibilityLabel={`Could not load files. ${props.slice().error}`}
            class="px-3 py-6 flex-col items-start gap-0.5"
          >
            <Text class="text-(--text-body-sm) font-semibold text-fg select-none">
              Could not load files
            </Text>
            <Text class="text-(--text-body-sm) text-fg-muted">{props.slice().error}</Text>
            <View class="flex-row pt-2.5">
              <Button
                testID="files-error-retry"
                size="sm"
                variant="secondary"
                accessibilityLabel="Try again"
                onPress={props.onRetry}
              >
                Try again
              </Button>
            </View>
          </View>
        ) : null
      }
    </>
  );
}
