import { type Accessor, computed, effect, View } from "nsh";
import {
  SigoLayout,
  type LayoutShellSnapshot,
  type ScratchSnapshot,
  type ShellSnapshot,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  type WebSurfaceSnapshot,
} from "sigo-native";

import type { DeskShellOverlaySlots } from "../../shell/index.ts";
import { toast, ToastViewport } from "../../ui/index.ts";
import { ExplainerPeek } from "../../web-surface/index.ts";
import { UndoCloseToast } from "../chrome/UndoCloseToast.tsx";
import { DeskNewTerminalDialog } from "../new-terminal/index.ts";
import { TerminalPeekOverlay } from "../peek/TerminalPeekOverlay.tsx";
import { ScratchSheet } from "../scratch/ScratchSheet.tsx";
import { WorktreePickerOverlay } from "../worktree/WorktreePickerOverlay.tsx";

export interface DeskWorkbenchOverlaysProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly sidebarCollapsed: Accessor<boolean>;
  readonly coreLost: Accessor<boolean>;
  readonly resolvedTheme: Accessor<"dark" | "light">;
  readonly newTerminalOpen: Accessor<boolean>;
  readonly onNewTerminalOpenChange: (open: boolean) => void;
  readonly slots?: DeskShellOverlaySlots;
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
  let shown = noticeId();
  effect(() => {
    const id = noticeId();
    if (!id || id === shown) return;
    shown = id;
    const title = props.layout?.()?.paneEditNotice;
    if (title) toast({ tone: "attention", title });
  });

  let shownRecoveries = new Set<string>();
  effect(() => {
    const ids = props.layout?.()?.pendingInputRecoveryIds ?? [];
    for (const recoveryId of ids) {
      if (shownRecoveries.has(recoveryId)) continue;
      toast({
        title: "Terminal input was not sent",
        tone: "attention",
        durationMs: Number.POSITIVE_INFINITY,
        action: {
          label: "Copy unsent text",
          onPress: () =>
            void SigoLayout.dispatch(JSON.stringify({ type: "copyPendingInput", recoveryId })),
        },
      });
    }
    shownRecoveries = new Set(ids);
  });

  return (
    <View
      testID="desk-workbench-overlays"
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
    >
      {props.slots?.worktreePicker ? (
        props.slots.worktreePicker()
      ) : props.layout ? (
        <WorktreePickerOverlay layout={props.layout} />
      ) : null}

      {props.slots?.scratchSheet ? (
        props.slots.scratchSheet()
      ) : props.scratch ? (
        <ScratchSheet
          scratch={props.scratch}
          snapshot={props.snapshot}
          theme={props.resolvedTheme()}
          sidebarCollapsed={props.sidebarCollapsed}
          coreLost={props.coreLost}
        />
      ) : null}

      {props.slots?.peek ? (
        props.slots.peek()
      ) : (
        <>
          {props.layout ? (
            <TerminalPeekOverlay
              layout={props.layout}
              sidebarCollapsed={props.sidebarCollapsed}
              {...(props.sidebarInbox ? { sidebarInbox: props.sidebarInbox } : {})}
            />
          ) : null}
          {props.webSurface ? (
            <ExplainerPeek
              webSurface={props.webSurface}
              sidebarCollapsed={props.sidebarCollapsed}
              {...(props.layout ? { theme: () => props.layout!().theme } : {})}
            />
          ) : null}
        </>
      )}

      {props.slots?.newTerminal ? (
        props.slots.newTerminal()
      ) : (
        <DeskNewTerminalDialog
          open={props.newTerminalOpen}
          onOpenChange={props.onNewTerminalOpenChange}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
        />
      )}

      {props.slots?.toasts ? (
        props.slots.toasts()
      ) : (
        <>
          {props.layout ? <UndoCloseToast layout={props.layout} /> : null}
          <ToastViewport />
        </>
      )}
    </View>
  );
}
