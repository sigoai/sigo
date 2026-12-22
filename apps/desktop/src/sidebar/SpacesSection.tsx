import { type Accessor, Clipboard, computed, signal, Text, View } from "nsh";
import {
  type ComputerGroupSliceVm,
  type ComputersSnapshot,
  type SidebarSpacesSliceVm,
  SigoComputers,
  SigoLayout,
  SigoShell,
} from "sigo-native";

import { Icon, IconButton, popupMenu, Scroll, toast } from "../ui/index.ts";
import {
  openWorktreePicker,
  type WorktreePickerMode,
} from "../workbench/worktree/open-worktree-picker.ts";
import { ComputerHeader } from "./ComputerHeader.tsx";
import { RemoteMachineRow } from "./RemoteMachineRow.tsx";
import { SpaceRow } from "./SpaceRow.tsx";
import {
  buildComputerFilterMenuItems,
  buildComputerLookup,
  computeSpaceTreeMeta,
  resolveComputerStatusInfo,
  resolveFilterButtonLabel,
} from "./spaces-model.ts";

export interface SpacesSectionProps {
  readonly spaces: Accessor<SidebarSpacesSliceVm>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly nowMs?: number;
  readonly skipNativePopup?: boolean;
  readonly onSelectSpace?: (spaceId: string) => void;
  readonly onRenameSpace?: (spaceId: string, name: string) => void;
  readonly onCreateSpace?: (environmentId: string, machineId?: string) => void;
  readonly onOpenWorktreePicker?: (spaceId: string, mode: WorktreePickerMode) => void;
  readonly onSetFilter?: (filter: string) => void;
  readonly onRetryComputer?: (environmentId: string) => void;
  readonly onOpenInFinder?: (path: string) => void;
  /** Opens Settings at Account and devices. */
  readonly onShowInMyComputers: () => void;
  /** Opens Settings at General, which describes this computer. */
  readonly onOpenComputerSettings: () => void;
}

function showSpaceUnavailable() {
  toast({ title: "Could not open this Space. Check its Computer and try again.", tone: "danger" });
}

function handleCopyPath(path: string) {
  void Clipboard.writeText(path).catch(() => {
    toast({ title: "Could not copy the path. Try again.", tone: "danger" });
  });
}

/**
 * Multi-computer Spaces sidebar section (`DeskShell.dc.html`, `DU-003`, SIGO-1105).
 *
 * - Capped at 45% sidebar height with independent scrolling.
 * - Signed-in Computer filter opens native `NSMenu` (`This computer`, `All computers`, per-Computer).
 * - Computer headers omit green dots for online local computer, show inline offline duration /
 *   refusal / syncing / approval code / Cloud states, and reveal `+` Space & Worktree actions on hover.
 * - Remote machines (`hc machine`) render under their host Computer with online empty state or
 *   disconnect reason.
 * - Spaces render canonical names, 18x18 neutral letter tiles, non-default branches + `↓N`,
 *   nested linked worktrees with elbow guides & aggregated status dots, and native context menus.
 */
export function SpacesSection(props: SpacesSectionProps) {
  const expanded = signal(true);
  const renamingSpaceId = signal<string | null>(null);

  const computerLookup = computed(() =>
    buildComputerLookup(props.computers?.().computers, props.spaces().computers),
  );

  const filterLabel = computed(() =>
    resolveFilterButtonLabel(props.spaces(), computerLookup().filterOptions),
  );

  const handleSelectSpace = (spaceId: string) => {
    if (props.onSelectSpace) {
      props.onSelectSpace(spaceId);
      return;
    }
    void SigoLayout.dispatch(JSON.stringify({ type: "selectSpace", spaceId })).then((snapshot) => {
      if (!snapshot.connected || snapshot.activeSpaceId !== spaceId) showSpaceUnavailable();
    }, showSpaceUnavailable);
  };

  const handleRenameSpace = (spaceId: string, name: string) => {
    renamingSpaceId.set(null);
    if (props.onRenameSpace) {
      props.onRenameSpace(spaceId, name);
      return;
    }
    void SigoLayout.dispatch(JSON.stringify({ type: "renameSpace", spaceId, name })).catch(() => {
      // Non-fatal when local core is disconnected.
    });
  };

  const handleCreateSpace = (environmentId: string, machineId?: string) => {
    if (props.onCreateSpace) {
      props.onCreateSpace(environmentId, machineId);
      return;
    }
    void SigoLayout.dispatch(
      JSON.stringify({ type: "createSpace", environmentId, machineId }),
    ).catch(() => {
      // Non-fatal when local core is disconnected.
    });
  };

  const handleOpenWorktreePicker = (spaceId: string, mode: WorktreePickerMode) => {
    if (props.onOpenWorktreePicker) {
      props.onOpenWorktreePicker(spaceId, mode);
      return;
    }
    openWorktreePicker(mode, spaceId);
  };

  const handleSetFilter = (filter: string) => {
    if (props.onSetFilter) {
      props.onSetFilter(filter);
      return;
    }
    void SigoComputers.setFilter(filter).catch(() => {
      // Non-fatal when account/computers service is offline.
    });
  };

  const handleRetryComputer = (environmentId: string) => {
    if (props.onRetryComputer) {
      props.onRetryComputer(environmentId);
      return;
    }
    void SigoComputers.retryComputer(environmentId).catch(() => {
      // Non-fatal when offline.
    });
  };

  const handleOpenInFinder = (path: string) => {
    if (props.onOpenInFinder) {
      props.onOpenInFinder(path);
      return;
    }
    void SigoShell.dispatch(JSON.stringify({ type: "revealInFinder", path })).catch(() => {
      // Non-fatal in headless fixtures without shell store.
    });
  };

  const openFilterMenu = () => {
    const items = buildComputerFilterMenuItems(
      computerLookup().filterOptions,
      props.spaces().filter,
      handleSetFilter,
    );
    void popupMenu(items, {
      menuId: "spaces-computer-filter",
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  const renderComputerGroup = (computer: Accessor<ComputerGroupSliceVm>) => {
    const statusInfo = computed(() => {
      const comp = computer();
      const verificationCode = computerLookup().verificationCodes.get(comp.environmentId);
      return resolveComputerStatusInfo(comp, {
        ...(verificationCode !== undefined && { verificationCode }),
        ...(props.nowMs !== undefined && { nowMs: props.nowMs }),
      });
    });

    const activeSpaceInGroup = computed(() => {
      const comp = computer();
      return comp.spaces.find((s) => s.active) ?? comp.spaces[0];
    });

    const spaceMetaList = computed(() => computeSpaceTreeMeta(computer().spaces));
    const hasRemoteMachines = computed(() => computer().remoteMachines.length > 0);
    const compEnvId = computed(() => computer().environmentId);
    const compName = computed(() => computer().name);
    const statusOfflineVisual = computed(() => statusInfo().offlineVisual);

    return (
      <View
        testID={`spaces-computer-group-${compEnvId()}`}
        role="region"
        accessibilityLabel={compName()}
        class="flex-col gap-0.5"
      >
        <ComputerHeader
          computer={computer}
          statusInfo={statusInfo}
          activeSpace={activeSpaceInGroup}
          nowMs={() => props.nowMs ?? Date.now()}
          {...(props.skipNativePopup ? { skipNativePopup: true } : {})}
          onCreateSpace={handleCreateSpace}
          onOpenWorktreePicker={handleOpenWorktreePicker}
          onRetry={handleRetryComputer}
          onShowInMyComputers={props.onShowInMyComputers}
          onOpenComputerSettings={props.onOpenComputerSettings}
        />

        <View testID={`spaces-computer-list-${compEnvId()}`} class="flex-col gap-0.5">
          <Each of={spaceMetaList()} key={(meta) => meta.space.spaceId}>
            {(meta) => (
              <SpaceRow
                space={() => meta().space}
                computer={computer}
                offlineVisual={statusOfflineVisual}
                hasNextSibling={() => meta().hasNextSibling}
                renaming={() => renamingSpaceId() === meta().space.spaceId}
                {...(props.skipNativePopup ? { skipNativePopup: true } : {})}
                onSelect={handleSelectSpace}
                onStartRename={(spaceId) => renamingSpaceId.set(spaceId)}
                onCommitRename={handleRenameSpace}
                onCancelRename={() => renamingSpaceId.set(null)}
                onOpenInFinder={handleOpenInFinder}
                onCopyPath={handleCopyPath}
                onOpenWorktreePicker={handleOpenWorktreePicker}
              />
            )}
          </Each>
        </View>

        {() =>
          hasRemoteMachines() ? (
            <View testID={`spaces-remote-machines-${compEnvId()}`} class="flex-col gap-0.5 mt-0.5">
              <Each of={computer().remoteMachines} key={(rm) => rm.id}>
                {(machine) => (
                  <RemoteMachineRow machine={machine} onCreateSpace={handleCreateSpace} />
                )}
              </Each>
            </View>
          ) : null
        }
      </View>
    );
  };

  return (
    <View
      testID="workbench-spaces-section"
      role="region"
      accessibilityLabel="Spaces"
      class="flex-col gap-1.5 overflow-hidden"
    >
      <View class="h-[24px] px-2 flex-row items-center justify-between gap-1 shrink-0">
        <View
          testID="spaces-section-toggle"
          role="button"
          accessible={true}
          focusable={true}
          accessibilityLabel="Spaces"
          accessibilityState={{ expanded: expanded() }}
          class="flex-row items-center gap-1 cursor-default select-none"
          onPress={() => expanded.set(!expanded())}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              expanded.set(!expanded());
            }
          }}
        >
          <Text class="text-(--text-label) font-semibold text-fg-subtle select-none">Spaces</Text>
        </View>

        {() =>
          props.spaces().signedIn ? (
            <View
              testID="spaces-computer-filter"
              role="button"
              accessible={true}
              focusable={true}
              accessibilityLabel="Filter by computer"
              class="h-[22px] px-2 flex-row items-center gap-1 rounded-(--radius-capsule) hover:bg-fill-hover cursor-default select-none"
              onPress={openFilterMenu}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  openFilterMenu();
                }
              }}
            >
              <Text
                testID="spaces-computer-filter-label"
                class="text-(--text-caption) text-fg-subtle select-none"
              >
                {() => filterLabel()}
              </Text>
              <Icon name="chevron-down" size="xs" tone="subtle" />
            </View>
          ) : (
            <IconButton
              testID="workbench-new-space"
              icon="plus"
              size="sm"
              variant="ghost"
              accessibilityLabel="New Space"
              onPress={() => handleCreateSpace(props.spaces().activeEnvironmentId)}
            />
          )
        }
      </View>

      {() =>
        expanded() ? (
          <Scroll testID="workbench-spaces-scroll" class="shrink min-h-0">
            <View testID="workbench-spaces-list" class="flex-col gap-2 pb-1">
              <Each of={props.spaces().computers} key={(comp) => comp.environmentId}>
                {(comp) => renderComputerGroup(comp)}
              </Each>
            </View>
          </Scroll>
        ) : null
      }
    </View>
  );
}
