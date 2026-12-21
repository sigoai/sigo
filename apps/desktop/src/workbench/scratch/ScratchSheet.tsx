import { type Accessor, computed, Text, View } from "nsh";
import { type ScratchSnapshot, type ShellSnapshot, SigoScratch } from "sigo-native";

import { TerminalSearchBar } from "../../terminal/index.ts";
import { Button, Icon, IconButton } from "../../ui/index.ts";
import { TerminalPaneView } from "../TerminalPaneView.tsx";

export interface ScratchSheetProps {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly theme?: string;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly coreLost?: Accessor<boolean>;
  readonly onOpenAsPane?: () => void;
}

function statusCopy(current: ScratchSnapshot): string {
  switch (current.phase) {
    case "opening":
      return "Opening Scratch terminal...";
    case "core_lost":
      return current.error || "The computer disconnected. Reconnect to continue.";
    case "error":
      return current.error || "Could not open the Scratch terminal.";
    default:
      return current.error;
  }
}

/**
 * Floating Scratch terminal sheet (`ScratchTerminal.dc.html`, Decision 0113, `DP-091`, `DP-112`,
 * `DU-012`, `SIGO-1189`). Renders the visible preparing/recovery states over the content area
 * without resizing or unmounting any underlying main layout pane.
 */
export function ScratchSheet(props: ScratchSheetProps) {
  const scratchPane = computed(() => {
    const id = props.scratch().paneId;
    return props.snapshot().panes.find((pane) => pane.paneId === id);
  });

  const handleOpenAsPane = () => {
    if (props.onOpenAsPane) {
      props.onOpenAsPane();
      return;
    }
    void SigoScratch.openAsPane().catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  const positionClass = computed(() => {
    const collapsed = props.sidebarCollapsed?.() ?? false;
    const leftEdge = collapsed ? "left-[4px]" : "left-[268px]";
    const zoomed = props.scratch().zoomed;
    return zoomed
      ? `absolute ${leftEdge} right-[4px] top-[42px] bottom-[4px]`
      : `absolute ${leftEdge} right-[4px] bottom-[4px]`;
  });

  const sheetHeightStyle = computed(() => {
    const current = props.scratch();
    if (current.zoomed) return {};
    return { height: current.sheetHeightPx > 0 ? current.sheetHeightPx : 342 };
  });

  const sheetLabel = computed(() => {
    const current = props.scratch();
    if (current.name && !current.heading) return `Scratch · ${current.name}`;
    return current.heading || "Scratch";
  });

  return (
    <View
      testID="scratch-sheet-container"
      class="absolute inset-0 z-30"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const current = props.scratch();
        if (!current.open) {
          return null;
        }
        const dimmed = (props.coreLost?.() ?? false) || current.phase === "core_lost";
        const zoomLabel = current.zoomed ? "Restore Scratch" : "Zoom Scratch";
        const status = statusCopy(current);
        const statusAction =
          current.phase === "opening"
            ? null
            : current.phase === "error"
              ? "Retry"
              : current.phase === "core_lost"
                ? "Reconnect"
                : current.error && current.recoveryAction === "retry_open_as_pane"
                  ? "Retry"
                  : null;
        const handleStatusAction = () => {
          if (current.phase === "ready") {
            void SigoScratch.openAsPane().catch(() => {});
          } else {
            void SigoScratch.retry();
          }
        };
        return (
          <View
            testID="scratch-sheet"
            role="dialog"
            accessibilityLabel={sheetLabel()}
            class={`${positionClass()} flex-col bg-surface-modal border border-line-overlay rounded-(--radius-card) corner-squircle overflow-hidden`}
            style={sheetHeightStyle()}
          >
            <View
              class={dimmed ? "relative flex-1 flex-col opacity-45" : "relative flex-1 flex-col"}
            >
              {/* Top drag-to-resize handle pill when not zoomed */}
              {!current.zoomed ? (
                <View
                  testID="scratch-sheet-resize-handle"
                  accessibilityLabel="Resize Scratch"
                  class="h-[8px] items-center justify-center"
                >
                  <View class="w-[36px] h-[4px] rounded-(--radius-capsule) bg-fill-strong" />
                </View>
              ) : null}

              {/* 40px Header */}
              <View
                testID="scratch-sheet-header"
                class="h-[40px] flex-row items-center gap-2 pl-3.5 pr-2 border-b border-line-hair"
              >
                <Icon name="terminal" size="sm" tone="muted" />
                <View class="flex-row items-center gap-1">
                  <Text
                    testID="scratch-sheet-heading"
                    class="text-(--text-body) font-semibold text-fg select-none"
                  >
                    Scratch
                  </Text>
                  {current.name.length > 0 ? (
                    <Text
                      testID="scratch-sheet-root"
                      class="text-(--text-body) text-fg-muted select-none"
                    >
                      {`· ${current.name}`}
                    </Text>
                  ) : null}
                </View>

                <View class="flex-1" />

                <View
                  testID="scratch-sheet-open-as-pane"
                  role="button"
                  focusable
                  accessibilityLabel="Open as pane"
                  class="h-[28px] flex-row items-center gap-2 px-3 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                  onFocus={() => {
                    void SigoScratch.setFocus("scratch-header").catch(() => {});
                  }}
                  onPress={handleOpenAsPane}
                >
                  <Text class="text-(--text-body-sm) font-medium text-fg">Open as pane</Text>
                  <Text class="text-(--text-caption) text-fg-subtle">⌘↵</Text>
                </View>

                <IconButton
                  icon={current.zoomed ? "minimize-2" : "maximize-2"}
                  size="md"
                  variant="ghost"
                  accessibilityLabel={zoomLabel}
                  testID="scratch-sheet-zoom"
                  onPress={() => {
                    void SigoScratch.setFocus("scratch-header").catch(() => {});
                    void SigoScratch.toggleZoom().catch(() => {});
                  }}
                />

                <IconButton
                  icon="x"
                  size="md"
                  variant="ghost"
                  accessibilityLabel="Hide Scratch"
                  testID="scratch-sheet-close"
                  onPress={() => {
                    void SigoScratch.close();
                  }}
                />
              </View>

              {/* Content area: terminal when ready, preparing/recovery feedback otherwise. */}
              <View
                testID="scratch-sheet-body"
                class="relative flex-1 bg-surface-card"
                onPress={() => {
                  if (current.phase === "ready") {
                    void SigoScratch.setFocus("scratch-input").catch(() => {});
                  }
                }}
              >
                {current.phase === "ready" ? (
                  <>
                    <TerminalPaneView paneId={current.paneId} snapshot={props.snapshot} />
                    <TerminalSearchBar
                      pane={scratchPane}
                      onFocusTerminal={() => {
                        void SigoScratch.setSearchOpen(false).catch(() => {});
                      }}
                    />
                    {current.error.length > 0 ? (
                      <View
                        testID="scratch-sheet-notice"
                        role="alert"
                        class="absolute left-3 right-3 bottom-3 flex-row items-center gap-2 rounded-(--radius-row) bg-surface-modal border border-line-overlay px-3 py-2"
                      >
                        <Text class="flex-1 text-(--text-body-sm) text-fg-muted">
                          {current.error}
                        </Text>
                        {current.recoveryAction === "retry_open_as_pane" ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            label="Retry"
                            testID="scratch-sheet-retry"
                            onPress={handleStatusAction}
                          />
                        ) : null}
                      </View>
                    ) : null}
                  </>
                ) : (
                  <View
                    testID="scratch-sheet-status"
                    role={current.phase === "error" ? "alert" : "status"}
                    class="absolute inset-0 items-center justify-center gap-2 px-4"
                  >
                    <Text class="text-(--text-body-sm) text-fg-muted">{status}</Text>
                    {statusAction ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        label={statusAction}
                        testID="scratch-sheet-status-action"
                        onPress={handleStatusAction}
                      />
                    ) : null}
                  </View>
                )}
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
