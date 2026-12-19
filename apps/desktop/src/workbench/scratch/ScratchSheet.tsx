import { type Accessor, computed, Text, View } from "nsh";
import { type ScratchSnapshot, type ShellSnapshot, SigoLayout, SigoScratch } from "sigo-native";

import { TerminalSearchBar } from "../../terminal/index.ts";
import { Icon, IconButton } from "../../ui/index.ts";
import { TerminalPaneView } from "../TerminalPaneView.tsx";

export interface ScratchSheetProps {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly theme?: string;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly coreLost?: Accessor<boolean>;
  readonly onOpenAsPane?: () => void;
}

/**
 * Floating Scratch terminal sheet (`ScratchTerminal.dc.html`, Decision 0113, `DP-091`, `DP-112`,
 * `DU-012`). Slides up over the bottom of the pane grid (40% default, full pane grid when zoomed)
 * without resizing or unmounting any underlying main layout pane. Takes control immediately on
 * summon with no Observing strip, and supports embedded terminal search and zoom.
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
    const terminalId = props.scratch().terminalId;
    if (terminalId.length === 0) return;
    void SigoLayout.dispatch(
      JSON.stringify({
        type: "splitPane",
        terminal: terminalId,
        direction: "right",
        title: props.scratch().heading || "Scratch",
      }),
    ).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  const positionClass = computed(() => {
    const collapsed = props.sidebarCollapsed?.() ?? false;
    const leftEdge = collapsed ? "left-[4px]" : "left-[268px]";
    const zoomed = props.scratch().zoomed;
    return zoomed
      ? `absolute ${leftEdge} right-[4px] top-[42px] bottom-[4px]`
      : `absolute ${leftEdge} right-[4px] bottom-[4px] h-[342px]`;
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
        const dimmed = props.coreLost?.() ?? false;
        const zoomLabel = current.zoomed ? "Restore Scratch" : "Zoom Scratch";
        return (
          <View
            testID="scratch-sheet"
            role="dialog"
            accessibilityLabel={current.root ? `Scratch · ${current.root}` : "Scratch"}
            class={`${positionClass()} flex-col bg-surface-modal border border-line-overlay rounded-(--radius-card) corner-squircle overflow-hidden`}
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
                    {current.heading || "Scratch"}
                  </Text>
                  {current.root.length > 0 && !current.heading.includes(current.root) ? (
                    <Text class="text-(--text-body) text-fg-muted select-none">
                      {`· ${current.root}`}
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
                    void SigoScratch.setFocus("scratch-header");
                  }}
                  onPress={handleOpenAsPane}
                >
                  <Text class="text-(--text-body-sm) font-medium text-fg">Open as pane</Text>
                  <Text class="text-(--text-caption) text-fg-subtle">Cmd+Enter</Text>
                </View>

                <IconButton
                  icon={current.zoomed ? "minimize-2" : "maximize-2"}
                  size="md"
                  variant="ghost"
                  accessibilityLabel={zoomLabel}
                  testID="scratch-sheet-zoom"
                  onPress={() => {
                    void SigoScratch.setFocus("scratch-header");
                    void SigoScratch.toggleZoom();
                  }}
                />

                <IconButton
                  icon="x"
                  size="md"
                  variant="ghost"
                  accessibilityLabel="Hide Scratch"
                  testID="scratch-sheet-close"
                  onPress={() => {
                    void SigoScratch.setFocus("scratch-header");
                    void SigoScratch.toggle();
                  }}
                />
              </View>

              {/* Embedded terminal body + search bar */}
              <View
                testID="scratch-sheet-body"
                class="relative flex-1 bg-surface-card"
                onPress={() => {
                  void SigoScratch.setFocus("scratch-input");
                }}
              >
                <TerminalPaneView paneId={current.paneId} snapshot={props.snapshot} />
                <TerminalSearchBar
                  pane={scratchPane}
                  onFocusTerminal={() => {
                    void SigoScratch.setSearchOpen(false);
                  }}
                />
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
