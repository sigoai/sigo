import { type Accessor, cleanup, computed, effect, type JSX, keymap, View } from "nsh";
import {
  type LayoutShellSnapshot,
  type ScratchSnapshot,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  SigoLayout,
  SigoScratch,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { CARD_GAP, type DeskShellOverlaySlots, SIDEBAR_OPEN_WIDTH } from "../../shell/index.ts";
import type { ShellSignals } from "../../shell/shell-signals.ts";
import { toast, ToastViewport } from "../../ui/index.ts";
import { UpdateStandingNotice } from "../../updater/UpdateNotices.tsx";
import { ExplainerPeek, stageKind } from "../../web-surface/index.ts";
import { UndoCloseToast } from "../chrome/UndoCloseToast.tsx";
import { DeskNewTerminalDialog } from "../new-terminal/index.ts";
import { TerminalPeekOverlay } from "../peek/TerminalPeekOverlay.tsx";
import { type ScratchStageBounds, scratchOwnsFocus } from "../scratch/scratch-sheet-model.ts";
import { ScratchSheet } from "../scratch/ScratchSheet.tsx";
import { ScratchSpaceChooser } from "../scratch/ScratchSpaceChooser.tsx";
import { WorktreePickerOverlay } from "../worktree/WorktreePickerOverlay.tsx";
import { PendingInputRecovery } from "./PendingInputRecovery.tsx";

export interface DeskWorkbenchOverlaysProps {
  readonly snapshot: ShellSignals;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly sidebarCollapsed: Accessor<boolean>;
  readonly rightRailInlineWidth: Accessor<number>;
  readonly coreLost: Accessor<boolean>;
  readonly resolvedTheme: Accessor<"dark" | "light">;
  readonly newTerminalOpen: Accessor<boolean>;
  readonly onNewTerminalOpenChange: (open: boolean) => void;
  readonly slots?: DeskShellOverlaySlots;
  readonly stageBounds?: Accessor<ScratchStageBounds | undefined>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  /** Over the peek and Scratch, and under the notices, whose Undo it offers. */
  readonly overview?: () => JSX.Element;
}

/**
 * Floating workbench overlay layer (`SIGO-1111`, `DU-012`).
 *
 * Hosts `DeskNewTerminal`, `TerminalPeek`, `ExplainerPeek`, `ScratchSheet`, `WorktreePicker`,
 * and `UndoCloseToast` + `ToastViewport` strictly outside the pane stage flow so opening or
 * closing any overlay never shrinks or reflows underlying PTY dimensions.
 */
export function DeskWorkbenchOverlays(props: DeskWorkbenchOverlaysProps) {
  const noticeId = computed(() => props.layout?.()?.paneEditNoticeId);
  const workbenchForeground = computed(() => stageKind(props.webSurface?.()) === "workbench");
  const pageLeft = () => (props.sidebarCollapsed() ? CARD_GAP : SIDEBAR_OPEN_WIDTH);
  let shown = noticeId();
  effect(() => {
    const id = noticeId();
    if (!id || id === shown) return;
    shown = id;
    const title = props.layout?.()?.paneEditNotice;
    if (title) toast({ tone: "attention", title });
  });

  // Another device changed the layout, so Resize mode ended without saving (Decision 0183).
  const stoppedId = computed(() => props.layout?.()?.paneResize?.stoppedId ?? 0);
  let stopped = stoppedId();
  effect(() => {
    const id = stoppedId();
    if (id === stopped) return;
    stopped = id;
    if (id === 0) return;
    const paneId = props.layout?.()?.paneResize?.stoppedPaneId;
    toast({
      id: "resize-stopped",
      title: "Resize stopped",
      description: "The layout changed on another device. Your sizes were not saved.",
      action: {
        label: "Resize again",
        onPress: () =>
          void SigoLayout.dispatch({ type: "beginPaneResize", paneId: paneId ?? null }).catch(
            () => {
              // The pane is gone, or the core is disconnected.
            },
          ),
      },
    });
  });

  // `Cmd+Enter` while Scratch owns focus converts the session into a normal pane (`Decision 0113`).
  effect(() => {
    const current = props.scratch?.();
    if (!current?.open || current.phase !== "ready" || props.newTerminalOpen()) return;
    if (!scratchOwnsFocus(current.focusTarget)) {
      return;
    }
    try {
      const unbind = keymap.bind(
        "cmd+enter",
        () => {
          const latest = props.scratch?.();
          if (!latest?.open || latest.phase !== "ready" || latest.placement === "placing") return;
          void SigoScratch.openAsPane().catch(() => {
            // Placement failures stay visible on the Scratch sheet notice until retried or dismissed.
          });
        },
        { when: "always", repeat: false, overFocused: true },
      );
      cleanup(() => unbind());
    } catch {
      // Non-fatal in headless test environments without keymap registration.
    }
  });

  return (
    <View
      testID="desk-workbench-overlays"
      class="absolute inset-0 z-40"
      style={{ pointerEvents: "box-none" }}
    >
      {props.slots?.worktreePicker ? (
        props.slots.worktreePicker()
      ) : props.layout ? (
        <WorktreePickerOverlay
          layout={props.layout}
          {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
        />
      ) : null}

      {props.slots?.peek ? (
        props.slots.peek()
      ) : (
        <>
          {() =>
            props.layout && workbenchForeground() ? (
              <TerminalPeekOverlay
                layout={props.layout}
                snapshot={props.snapshot}
                sidebarCollapsed={props.sidebarCollapsed}
                {...(props.sidebarInbox ? { sidebarInbox: props.sidebarInbox } : {})}
              />
            ) : null
          }
          {props.webSurface ? (
            <ExplainerPeek
              webSurface={props.webSurface}
              sidebarCollapsed={props.sidebarCollapsed}
              rightRailInlineWidth={props.rightRailInlineWidth}
              {...(props.layout ? { theme: () => props.layout!().theme } : {})}
            />
          ) : null}
        </>
      )}

      {props.slots?.scratchSheet ? (
        props.slots.scratchSheet()
      ) : props.scratch ? (
        <ScratchSheet
          scratch={props.scratch}
          snapshot={props.snapshot}
          theme={props.resolvedTheme()}
          sidebarCollapsed={props.sidebarCollapsed}
          coreLost={props.coreLost}
          {...(props.stageBounds ? { stageBounds: props.stageBounds } : {})}
        />
      ) : null}

      {props.scratch ? (
        <ScratchSpaceChooser
          scratch={props.scratch}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
        />
      ) : null}

      {props.slots?.newTerminal ? (
        props.slots.newTerminal()
      ) : (
        <DeskNewTerminalDialog
          open={props.newTerminalOpen}
          onOpenChange={props.onNewTerminalOpenChange}
          {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
        />
      )}

      {() =>
        props.layout && workbenchForeground() ? (
          <View
            class="absolute inset-x-0 top-24 items-center"
            style={{ pointerEvents: "box-none" }}
          >
            <PendingInputRecovery layout={props.layout} />
          </View>
        ) : null
      }
      {props.overview?.()}

      {props.slots?.toasts ? (
        props.slots.toasts()
      ) : (
        <>
          {props.layout ? (
            <View
              class="absolute top-0 right-2 bottom-2"
              style={{ left: pageLeft(), pointerEvents: "box-none" }}
            >
              <UndoCloseToast layout={props.layout} />
            </View>
          ) : null}
          {props.updaterSnapshot ? (
            <View
              class="absolute top-0 right-2 bottom-2"
              style={{ left: pageLeft(), pointerEvents: "box-none" }}
            >
              <UpdateStandingNotice updater={props.updaterSnapshot} />
            </View>
          ) : null}
          <ToastViewport pageLeft={pageLeft} />
        </>
      )}
    </View>
  );
}
