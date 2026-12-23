import { type Accessor, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { FilesRailSliceVm } from "sigo-native";

import { Button, Icon, IconButton } from "../ui/index.ts";

export interface FilesRailHeaderProps {
  readonly slice: Accessor<FilesRailSliceVm>;
  readonly isFilesTab: Accessor<boolean>;
  readonly isChangesTab: Accessor<boolean>;
  readonly filterOpen: Accessor<boolean>;
  readonly onSelectTab: (tab: "files" | "changes") => void;
  readonly onToggleFilter: () => void;
  readonly onFilterChange: (query: string) => void;
  readonly onTogglePin: () => void;
  readonly onRetry: () => void;
}

export function FilesRailHeader(props: FilesRailHeaderProps) {
  return (
    <>
      <View testID="files-rail-header" class="h-[44px] shrink-0 flex-row items-center pl-[3px]">
        <View
          role="tablist"
          accessibilityLabel="Right rail view"
          class="flex-row items-center gap-0.5"
        >
          <View
            testID="files-tab-files"
            role="tab"
            accessibilityLabel="Files"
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
            accessibilityLabel={`Changes, ${props.slice().changesFileCount} files`}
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
                  class="text-(--text-label) font-mono text-fg-subtle select-none"
                >
                  {`${props.slice().changesFileCount}`}
                </Text>
              ) : null
            }
          </View>
        </View>
      </View>

      <View
        testID="files-rail-root-row"
        class="h-[28px] shrink-0 flex-row items-center gap-1.5 pl-3 pr-1"
      >
        <Text class="max-w-[130px] text-(--text-body) font-semibold text-fg truncate select-none">
          {() => props.slice().rootName || "Files"}
        </Text>
        <Text class="flex-1 text-(--text-label) text-fg-subtle truncate select-none">
          {() => props.slice().rootDetail}
        </Text>
        <IconButton
          testID="files-filter-toggle"
          icon="search"
          size="sm"
          variant="ghost"
          selected={props.filterOpen()}
          accessibilityLabel="Filter files"
          onPress={props.onToggleFilter}
        />
        <IconButton
          testID="files-pin-toggle"
          icon={props.slice().pinned ? "pin-off" : "pin"}
          size="sm"
          variant="ghost"
          selected={props.slice().pinned}
          accessibilityLabel="Keep this folder"
          onPress={props.onTogglePin}
        />
      </View>

      {() =>
        props.filterOpen() ? (
          <View
            testID="files-filter-bar"
            class="h-[30px] shrink-0 mt-1 mb-1.5 ml-2 px-2.5 flex-row items-center gap-2 rounded-(--radius-capsule) bg-fill-regular border border-line-well-focus"
          >
            <Icon name="search" size="xs" tone="subtle" />
            <Input
              testID="files-filter-input"
              accessibilityLabel="Filter files"
              placeholder="Filter files..."
              value={props.slice().filterQuery}
              onChange={(event) => props.onFilterChange(event.value)}
              class="flex-1 bg-transparent text-(--text-body-sm) text-fg"
            />
            <Text class="text-(--text-label) text-fg-subtle select-none">
              {`${props.slice().entries.length}`}
            </Text>
          </View>
        ) : null
      }

      {() =>
        props.slice().offline ? (
          <View
            testID="files-offline-notice"
            role="status"
            accessibilityLabel="Computer offline"
            class="shrink-0 mt-0.5 mb-1.5 ml-2 px-2.5 py-2 flex-col gap-0.5 rounded-(--radius-row) bg-fill-faint"
          >
            <Text class="text-(--text-body-sm) font-semibold text-fg select-none">
              Computer offline
            </Text>
            <Text class="text-(--text-label) text-fg-muted select-none">
              {props.slice().offlineDetail ||
                "Showing last known files. Files open again when the computer is back."}
            </Text>
          </View>
        ) : null
      }

      {() =>
        props.slice().error && !props.slice().offline ? (
          <View
            testID="files-error-notice"
            role="alert"
            accessibilityLabel={`Could not load files. ${props.slice().error}`}
            class="mx-2 my-1 px-2.5 py-2 flex-col gap-0.5 rounded-(--radius-row) bg-fill-faint"
          >
            <Text class="text-(--text-body-sm) font-semibold text-fg select-none">
              Could not load files
            </Text>
            <Text class="text-(--text-label) text-fg-muted">{props.slice().error}</Text>
            <View class="flex-row pt-1.5">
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
