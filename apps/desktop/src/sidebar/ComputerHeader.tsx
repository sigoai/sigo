import { type Accessor, computed, signal, Text, View } from "nsh";
import type { ComputerGroupSliceVm, SidebarSpaceSliceVm } from "sigo-native";

import { IconButton, popupMenu, Tooltip } from "../ui/index.ts";
import type { WorktreePickerMode } from "../workbench/worktree/open-worktree-picker.ts";
import {
  buildComputerContextMenuItems,
  newSpaceUnavailableReason,
  worktreeUnavailableReason,
} from "./sidebar-menus.ts";
import type { ComputerStatusInfo } from "./spaces-model.ts";

interface ComputerHeaderProps {
  readonly computer: Accessor<ComputerGroupSliceVm>;
  readonly statusInfo: Accessor<ComputerStatusInfo>;
  /** The Space the header's worktree button acts on. */
  readonly activeSpace: Accessor<SidebarSpaceSliceVm | undefined>;
  readonly nowMs: () => number;
  readonly skipNativePopup?: boolean;
  readonly onCreateSpace: (environmentId: string) => void;
  readonly onOpenWorktreePicker: (spaceId: string, mode: WorktreePickerMode) => void;
  readonly onRetry: (environmentId: string) => void;
  readonly onShowInMyComputers: () => void;
  readonly onOpenComputerSettings: () => void;
}

function statusTextClass(tone: "subtle" | "attention" | "danger" | "done"): string {
  switch (tone) {
    case "danger":
      return "text-(--text-caption) text-danger select-none truncate";
    case "attention":
      return "text-(--text-caption) text-status-attention select-none truncate";
    case "done":
      return "text-(--text-caption) text-status-done select-none truncate";
    default:
      return "text-(--text-caption) text-fg-subtle select-none truncate";
  }
}

/** Computer row: name, inline status, New worktree / New Space actions and its native menu. */
export function ComputerHeader(props: ComputerHeaderProps) {
  const hovered = signal(false);
  const environmentId = computed(() => props.computer().environmentId);
  const name = computed(() => props.computer().name);
  const newSpaceReason = computed(() => newSpaceUnavailableReason(props.computer()));
  const worktreeReason = computed(() =>
    worktreeUnavailableReason(props.activeSpace(), props.computer()),
  );

  const openContextMenu = (at?: { readonly x: number; readonly y: number }) => {
    const items = buildComputerContextMenuItems(props.computer(), props.nowMs(), {
      onCreateSpace: () => props.onCreateSpace(environmentId()),
      onShowInMyComputers: props.onShowInMyComputers,
      onOpenComputerSettings: props.onOpenComputerSettings,
    });
    void popupMenu(items, {
      menuId: `computer-context-${environmentId()}`,
      ...(at ? { at } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  return (
    <View
      testID={`spaces-computer-header-${environmentId()}`}
      class="h-[24px] pl-2 pr-0.5 flex-row items-center gap-1.5 select-none"
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onContextMenu={(e) => openContextMenu(e.pagePosition)}
    >
      <Text class="text-(--text-caption) font-medium text-fg-subtle select-none truncate">
        {() => name()}
      </Text>

      {() =>
        props.statusInfo().label ? (
          <View class="flex-1 flex-row items-center gap-1.5 overflow-hidden">
            <Text
              testID={`computer-status-${environmentId()}`}
              class={statusTextClass(props.statusInfo().tone)}
            >
              {() => props.statusInfo().label ?? ""}
            </Text>
            {() =>
              props.statusInfo().showRetry ? (
                <View
                  testID={`computer-retry-${environmentId()}`}
                  role="button"
                  accessible={true}
                  focusable={true}
                  accessibilityLabel={`Retry ${name()}`}
                  class="px-1.5 py-0.5 rounded-(--radius-inner) bg-fill-regular hover:bg-fill-hover cursor-default"
                  onPress={() => props.onRetry(environmentId())}
                >
                  <Text class="text-(--text-caption) text-fg-muted select-none">Retry</Text>
                </View>
              ) : null
            }
          </View>
        ) : (
          <View class="flex-1" />
        )
      }

      <View
        testID={`computer-header-actions-${environmentId()}`}
        class="flex-row items-center gap-0.5 shrink-0"
        style={{ opacity: hovered() ? 1 : 0.72 }}
      >
        <IconButton
          testID={`computer-new-worktree-${environmentId()}`}
          icon="git-branch"
          size="sm"
          variant="ghost"
          disabled={worktreeReason() !== null}
          accessibilityLabel={
            worktreeReason() === null
              ? `New worktree on ${name()}`
              : `New worktree on ${name()} - ${worktreeReason()}`
          }
          tooltip={
            <Tooltip>
              {() =>
                worktreeReason() === null ? "New worktree" : `New worktree - ${worktreeReason()}`
              }
            </Tooltip>
          }
          onPress={() => {
            const space = props.activeSpace();
            if (space && worktreeReason() === null) {
              props.onOpenWorktreePicker(space.spaceId, "new");
            }
          }}
        />
        <IconButton
          testID={`computer-new-space-${environmentId()}`}
          icon="plus"
          size="sm"
          variant="ghost"
          disabled={newSpaceReason() !== null}
          accessibilityLabel={
            newSpaceReason() === null
              ? `New Space on ${name()}`
              : `New Space on ${name()} - ${newSpaceReason()}`
          }
          tooltip={
            <Tooltip>
              {() => (newSpaceReason() === null ? "New Space" : `New Space - ${newSpaceReason()}`)}
            </Tooltip>
          }
          onPress={() => props.onCreateSpace(environmentId())}
        />
      </View>
    </View>
  );
}
