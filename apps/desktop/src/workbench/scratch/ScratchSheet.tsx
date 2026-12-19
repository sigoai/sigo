import { type Accessor, computed, Text, View } from "nsh";
import { type ScratchSnapshot, type ShellSnapshot, SigoScratch } from "sigo-native";

import { TerminalSearchBar } from "../../terminal/index.ts";
import { TerminalPaneView } from "../TerminalPaneView.tsx";
import { workbenchTokens } from "../tokens.ts";

export interface ScratchSheetProps {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly theme?: string;
}

/**
 * Floating Scratch terminal sheet (`Cmd+J` / View -> Toggle Scratch, `DP-091`, `DP-112`).
 * Renders over the workbench without resizing or unmounting any active main layout pane.
 */
export function ScratchSheet(props: ScratchSheetProps) {
  const tokens = computed(() => workbenchTokens(props.theme ?? "dark"));
  const scratchPane = computed(() => {
    const id = props.scratch().paneId;
    return props.snapshot().panes.find((pane) => pane.paneId === id);
  });

  return (
    <View testID="scratch-sheet-container" class="absolute inset-x-4 bottom-4 z-30">
      {() => {
        const current = props.scratch();
        if (!current.open) {
          return null;
        }
        return (
          <View
            testID="scratch-sheet"
            class="flex flex-col gap-1 rounded-lg p-2"
            style={{
              backgroundColor: tokens().surfaceCard,
              borderColor: tokens().lineHair,
              borderWidth: 1,
              borderRadius: tokens().panelRadius,
              height: current.zoomed ? 480 : 280,
            }}
          >
            <View
              testID="scratch-sheet-header"
              class="flex-row items-center justify-between gap-2 px-2 py-1"
            >
              <Text
                testID="scratch-sheet-heading"
                class="font-semibold"
                style={{ color: tokens().fg }}
              >
                {current.heading || "Scratch"}
              </Text>
              <View class="flex-row items-center gap-2">
                <View
                  testID="scratch-sheet-zoom"
                  role="button"
                  focusable
                  class="px-2 py-1"
                  onFocus={() => {
                    void SigoScratch.setFocus("scratch-header");
                  }}
                  onPress={() => {
                    void SigoScratch.toggleZoom();
                  }}
                >
                  <Text style={{ color: tokens().fgMuted }}>
                    {current.zoomed ? "Restore Scratch" : "Zoom Scratch"}
                  </Text>
                </View>
                <View
                  testID="scratch-sheet-close"
                  role="button"
                  focusable
                  class="px-2 py-1"
                  onFocus={() => {
                    void SigoScratch.setFocus("scratch-header");
                  }}
                  onPress={() => {
                    void SigoScratch.toggle();
                  }}
                >
                  <Text style={{ color: tokens().fgMuted }}>Close</Text>
                </View>
              </View>
            </View>

            <View
              testID="scratch-sheet-body"
              class="flex-1"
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
        );
      }}
    </View>
  );
}
