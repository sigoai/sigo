import { View } from "nsh";

import { Tooltip } from "../../ui/index.ts";
import {
  createScratchSheetController,
  type ScratchSheetActionOverrides,
  type ScratchSheetProps,
} from "./scratch-sheet-controller.ts";
import { ScratchSheetBody } from "./ScratchSheetBody.tsx";
import { ScratchSheetHeader } from "./ScratchSheetHeader.tsx";

export type { ScratchSheetActionOverrides, ScratchSheetProps };

/**
 * Floating native Scratch terminal sheet (`ScratchTerminal.dc.html`, Decision 0113, `DP-091`,
 * `DP-112`, `DU-012`, `SIGO-1189`, `SIGO-1190`).
 *
 * One outer animated surface (header, handle, and direct `sigo.pane` body move together), geometry
 * follows the measured pane grid with no background layout/PTY change, and motion does
 * not gate terminal readiness or focus. Waiting/recovery copy stays inside the body.
 */
export function ScratchSheet(props: ScratchSheetProps) {
  const model = createScratchSheetController(props);
  return (
    <View
      testID="scratch-sheet-container"
      class="absolute inset-0 z-40"
      style={{ pointerEvents: "box-none", zIndex: 45 }}
      onLayout={(event) => {
        const { width, height } = event.bounds.size;
        if (width > 0 && height > 0) model.viewport.set({ width, height });
      }}
    >
      <View class="absolute top-0 left-0 right-0" style={model.clipStyle()}>
        <View
          testID="scratch-sheet"
          role="dialog"
          accessibilityLabel={model.sheetLabel()}
          accessibilityElementsHidden={!model.present() || model.exiting()}
          class="absolute flex-col bg-surface-modal border border-line-overlay rounded-(--radius-card) corner-squircle overflow-hidden"
          style={model.sheetStyle()}
        >
          <View
            testID="scratch-sheet-content"
            class="relative flex-1 min-h-0 flex-col"
            style={model.contentStyle()}
          >
            <View
              testID="scratch-sheet-resize-handle"
              role="adjustable"
              focusable
              accessibilityLabel="Resize Scratch"
              accessibilityValue={{
                min: model.heightMin(),
                max: model.heightMax(),
                now: model.heightNow(),
              }}
              tooltip={<Tooltip>Drag to resize</Tooltip>}
              class="absolute top-0 left-0 right-0 z-20 h-[8px] items-center justify-center bg-surface-modal"
              style={model.handleStyle()}
              onPanStart={model.handlePanStart}
              onMouseMove={model.handleMouseMove}
              onPanEnd={model.handlePanEnd}
              onMouseEnter={() => model.handleHovered.set(true)}
              onMouseLeave={() => model.handleHovered.set(false)}
              onFocus={() => model.handleFocused.set(true)}
              onBlur={() => model.handleFocused.set(false)}
              onKeyDown={model.handleResizeKeyDown}
            >
              <View
                testID="scratch-sheet-resize-pill"
                style={{ pointerEvents: "none" }}
                class={model.pillClass()}
              />
            </View>

            <ScratchSheetHeader
              current={model.display}
              rootName={model.rootName}
              zoomLabel={model.zoomLabel}
              canOpenAsPane={model.canOpenAsPane}
              busyAsPane={model.busyAsPane}
              openAsPaneClass={model.openAsPaneClass}
              onSetFocus={model.setFocusTarget}
              onOpenAsPane={model.handleOpenAsPane}
              onToggleZoom={model.handleToggleZoom}
              onClose={model.handleClose}
            />
            <ScratchSheetBody
              display={model.display}
              present={model.present}
              exiting={model.exiting}
              showTerminal={model.showTerminal}
              dimmed={model.dimmed}
              statusCopy={model.statusCopy}
              statusAction={model.statusAction}
              errorNoticeVisible={model.errorNoticeVisible}
              scratchPane={model.scratchPane}
              onSurface={(surface) => model.surfaceRef.set(surface)}
              onFocusInput={model.focusScratchInput}
              onFocusTerminal={model.focusScratchInput}
              onRetry={model.handleRetry}
              onOpenAsPane={model.handleOpenAsPane}
              onDismissError={model.handleDismissError}
            />
          </View>
          <View
            testID="scratch-sheet-tail"
            class="shrink-0 bg-surface-card"
            style={model.tailStyle()}
          />
        </View>
      </View>
    </View>
  );
}
