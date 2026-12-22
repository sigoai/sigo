import { type Accessor, computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { ComputerGroupSliceVm, SidebarSpaceSliceVm } from "sigo-native";

import { Icon, popupMenu, StatusIndicator } from "../ui/index.ts";
import type { WorktreePickerMode } from "../workbench/worktree/open-worktree-picker.ts";
import { buildSpaceContextMenuItems } from "./sidebar-menus.ts";
import {
  formatBehindCount,
  formatWorktreeLabel,
  spaceInitial,
  visibleSpaceBranch,
} from "./spaces-model.ts";

export interface SpaceRowProps {
  readonly space: Accessor<SidebarSpaceSliceVm>;
  readonly computer: Accessor<ComputerGroupSliceVm>;
  readonly offlineVisual: Accessor<boolean>;
  readonly hasNextSibling: Accessor<boolean>;
  readonly renaming: Accessor<boolean>;
  readonly skipNativePopup?: boolean;
  readonly onSelect: (spaceId: string) => void;
  readonly onStartRename: (spaceId: string) => void;
  readonly onCommitRename: (spaceId: string, name: string) => void;
  readonly onCancelRename: () => void;
  readonly onOpenInFinder: (path: string) => void;
  readonly onCopyPath: (path: string) => void;
  readonly onOpenWorktreePicker: (spaceId: string, mode: WorktreePickerMode) => void;
}

/**
 * Renders either a main checkout Space row (30px, neutral 18x18 letter tile, canonical name,
 * non-default branch, monospace behind count) or a nested linked-worktree row (26px, elbow guide
 * line, git-branch icon, aggregated highest-priority agent status dot).
 *
 * Uses fine-grained NSH `computed` accessors so parent slice refreshes never remount unchanged
 * Space rows (`nsh test --trace`).
 */
export function SpaceRow(props: SpaceRowProps) {
  const draftName = signal("");
  const composing = signal(false);

  const spaceId = computed(() => props.space().spaceId);
  const displayName = computed(() => props.space().displayName);
  const isNested = computed(() => props.space().nested);
  const isActive = computed(() => props.space().active);
  const highestAgentState = computed(() => props.space().highestAgentState);
  const behindText = computed(() => formatBehindCount(props.space().behind));
  const branchText = computed(() => visibleSpaceBranch(props.space()));
  const worktreeLabel = computed(() => formatWorktreeLabel(props.space()));
  const tileLetter = computed(() => spaceInitial(displayName()));

  const openContextMenu = (at?: { readonly x: number; readonly y: number }) => {
    const space = props.space();
    const computer = props.computer();
    const items = buildSpaceContextMenuItems(space, computer, {
      onRename: () => {
        draftName.set(space.displayName);
        composing.set(false);
        props.onStartRename(space.spaceId);
      },
      onOpenInFinder: props.onOpenInFinder,
      onCopyPath: props.onCopyPath,
      onOpenWorktreePicker: props.onOpenWorktreePicker,
    });
    void popupMenu(items, {
      menuId: `space-context-${space.spaceId}`,
      ...(at ? { at } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  const commitIfValid = () => {
    if (composing()) return;
    const next = draftName().trim();
    const currentName = displayName();
    if (next.length > 0 && next !== currentName) {
      props.onCommitRename(spaceId(), next);
    } else {
      props.onCancelRename();
    }
  };

  const renderInlineRenameInput = () => (
    <Input
      testID={`space-rename-input-${spaceId()}`}
      accessibilityLabel={`Rename ${displayName()}`}
      value={draftName()}
      autoFocus={true}
      selectTextOnFocus={true}
      submitBehavior="submit"
      class="flex-1 h-[22px] px-1.5 bg-surface-card text-(--text-body) text-fg rounded-(--radius-inner)"
      onChange={(e) => {
        draftName.set(e.value);
      }}
      onCompositionChange={(e) => {
        composing.set(e.composing);
      }}
      onSubmit={() => {
        commitIfValid();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          props.onCancelRename();
          return;
        }
        if (e.key === "Enter" && !composing()) {
          commitIfValid();
        }
      }}
      onFocusOut={() => {
        commitIfValid();
      }}
    />
  );

  return (
    <>
      {() =>
        isNested() ? (
          <View
            testID={`workbench-space-${spaceId()}`}
            role="button"
            accessible={true}
            focusable={true}
            accessibilityLabel={`Worktree ${worktreeLabel()}`}
            accessibilityState={{ selected: isActive() }}
            class={
              isActive()
                ? "relative h-[26px] pl-[34px] pr-2 flex-row items-center gap-2 bg-fill-selected rounded-(--radius-row) corner-squircle cursor-default select-none"
                : "relative h-[26px] pl-[34px] pr-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
            }
            onPress={() => {
              if (!props.renaming()) props.onSelect(spaceId());
            }}
            onKeyDown={(e) => {
              if (!props.renaming() && (e.key === "Enter" || e.key === " ")) {
                props.onSelect(spaceId());
              }
            }}
            onContextMenu={(e) => {
              openContextMenu(e.pagePosition);
            }}
          >
            {() =>
              props.hasNextSibling() ? (
                <View
                  testID={`space-worktree-guide-${spaceId()}`}
                  class="absolute left-[17px] top-[-1px] bottom-[-1px] w-[1px] bg-line"
                  style={{ pointerEvents: "none" }}
                />
              ) : null
            }
            <View
              testID={`space-worktree-elbow-${spaceId()}`}
              class="absolute left-[17px] top-[-1px] w-[12px] h-[15px] border-l border-b border-line rounded-bl-(--radius-inner)"
              style={{ pointerEvents: "none" }}
            />
            <Icon name="git-branch" size="xs" tone="subtle" />
            {() =>
              props.renaming() ? (
                renderInlineRenameInput()
              ) : (
                <Text
                  testID={`space-label-${spaceId()}`}
                  class={
                    props.offlineVisual()
                      ? "flex-1 text-(--text-body) text-fg-subtle select-none truncate"
                      : isActive()
                        ? "flex-1 text-(--text-body) text-fg select-none truncate"
                        : "flex-1 text-(--text-body) text-fg-muted select-none truncate"
                  }
                >
                  {() => worktreeLabel()}
                </Text>
              )
            }
            <StatusIndicator
              testID={`space-worktree-status-${spaceId()}`}
              state={highestAgentState()}
              dotOnly={true}
            />
          </View>
        ) : (
          <View
            testID={`workbench-space-${spaceId()}`}
            role="button"
            accessible={true}
            focusable={true}
            accessibilityLabel={displayName()}
            accessibilityState={{ selected: isActive() }}
            class={
              isActive()
                ? "h-[30px] px-2 flex-row items-center gap-2 bg-fill-selected rounded-(--radius-row) corner-squircle cursor-default select-none"
                : "h-[30px] px-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
            }
            onPress={() => {
              if (!props.renaming()) props.onSelect(spaceId());
            }}
            onKeyDown={(e) => {
              if (!props.renaming() && (e.key === "Enter" || e.key === " ")) {
                props.onSelect(spaceId());
              }
            }}
            onContextMenu={(e) => {
              openContextMenu(e.pagePosition);
            }}
          >
            <View
              testID={`space-tile-${spaceId()}`}
              class={
                props.offlineVisual()
                  ? "w-[18px] h-[18px] shrink-0 items-center justify-center rounded-(--radius-inner) bg-fill-faint"
                  : "w-[18px] h-[18px] shrink-0 items-center justify-center rounded-(--radius-inner) bg-fill-regular"
              }
            >
              <Text
                class={
                  props.offlineVisual()
                    ? "text-(--text-caption) font-semibold text-fg-subtle select-none"
                    : "text-(--text-caption) font-semibold text-fg-muted select-none"
                }
              >
                {() => tileLetter()}
              </Text>
            </View>

            {() =>
              props.renaming() ? (
                renderInlineRenameInput()
              ) : (
                <>
                  <Text
                    testID={`space-label-${spaceId()}`}
                    class={
                      props.offlineVisual()
                        ? "shrink-0 text-(--text-body) text-fg-subtle select-none"
                        : "shrink-0 text-(--text-body) text-fg select-none"
                    }
                  >
                    {() => displayName()}
                  </Text>
                  {() =>
                    branchText() ? (
                      <Text
                        testID={`space-branch-${spaceId()}`}
                        class="flex-1 text-(--text-caption) text-fg-subtle select-none truncate"
                      >
                        {() => branchText() ?? ""}
                      </Text>
                    ) : (
                      <View class="flex-1" />
                    )
                  }
                  {() =>
                    behindText() ? (
                      <Text
                        testID={`space-behind-${spaceId()}`}
                        class="shrink-0 font-mono text-(--text-caption) text-fg-subtle select-none"
                      >
                        {() => behindText() ?? ""}
                      </Text>
                    ) : null
                  }
                </>
              )
            }
          </View>
        )
      }
    </>
  );
}
