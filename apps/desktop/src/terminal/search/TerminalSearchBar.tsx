import { type Accessor, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type PaneSummarySnapshot, SigoShell } from "sigo-native";

import { formatSearchStatus, terminalVisualTokens } from "../tokens.ts";

export interface TerminalSearchBarProps {
  readonly pane: Accessor<PaneSummarySnapshot | undefined>;
  readonly onFocusTerminal?: () => void;
}

const tokens = terminalVisualTokens("dark");

/**
 * In-pane terminal search bar (`Cmd+F`) backed by native `sigo-vt` search (`TerminalSearch.dc.html`,
 * `NT-04`, `DP-103`). Only renders search metadata and dispatches typed intents to Rust.
 */
export function TerminalSearchBar(props: TerminalSearchBarProps) {
  return (
    <View class="absolute top-2 right-2 z-10">
      {() => {
        const current = props.pane();
        if (!current || !current.searchOpen) {
          return null;
        }
        const paneId = current.paneId;
        const statusText = formatSearchStatus(
          current.searchQuery,
          current.searchMatchTotal,
          current.searchActiveIndex,
        );
        return (
          <View
            testID={`terminal-search-${paneId}`}
            role="search"
            class="flex-row items-center gap-2 rounded-md px-3 py-1"
            style={{
              backgroundColor: tokens.surfaceCard,
              borderColor: tokens.lineHair,
            }}
          >
            <View testID={`terminal-search-input-${paneId}`} class="flex-1">
              <Input
                value={current.searchQuery}
                placeholder="Find terminal content"
                autoFocus
                submitBehavior="submit"
                class="flex-1 px-2 py-1"
                onChange={({ value: nextQuery }: { value: string }) => {
                  void SigoShell.dispatch(
                    JSON.stringify({
                      type: "updatePaneSearch",
                      paneId,
                      query: nextQuery,
                      caseSensitive: current.searchCaseSensitive,
                    }),
                  );
                }}
                onSubmit={() => {
                  void SigoShell.dispatch(
                    JSON.stringify({
                      type: "navigatePaneSearch",
                      paneId,
                      direction: 1,
                    }),
                  );
                }}
                onKeyPress={({ key }: { key: string }) => {
                  if (key === "Escape") {
                    void SigoShell.dispatch(
                      JSON.stringify({
                        type: "setPaneSearchOpen",
                        paneId,
                        open: false,
                      }),
                    );
                    props.onFocusTerminal?.();
                  }
                }}
              />
            </View>
            <View
              testID={`terminal-search-case-${paneId}`}
              role="button"
              class="rounded-full px-2 py-1"
              style={{
                backgroundColor: current.searchCaseSensitive
                  ? tokens.fillSelected
                  : tokens.surfaceFloat,
              }}
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "updatePaneSearch",
                    paneId,
                    query: current.searchQuery,
                    caseSensitive: !current.searchCaseSensitive,
                  }),
                );
              }}
            >
              <Text>Match case</Text>
            </View>
            <View
              testID={`terminal-search-prev-${paneId}`}
              role="button"
              class="rounded-full px-2 py-1"
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "navigatePaneSearch",
                    paneId,
                    direction: -1,
                  }),
                );
              }}
            >
              <Text>Previous match</Text>
            </View>
            <View
              testID={`terminal-search-next-${paneId}`}
              role="button"
              class="rounded-full px-2 py-1"
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "navigatePaneSearch",
                    paneId,
                    direction: 1,
                  }),
                );
              }}
            >
              <Text>Next match</Text>
            </View>
            <Text testID={`terminal-search-status-${paneId}`} role="status">
              {statusText}
            </Text>
            <View
              testID={`terminal-search-close-${paneId}`}
              role="button"
              class="rounded-full px-2 py-1"
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "setPaneSearchOpen",
                    paneId,
                    open: false,
                  }),
                );
                props.onFocusTerminal?.();
              }}
            >
              <Text>Close search</Text>
            </View>
          </View>
        );
      }}
    </View>
  );
}

export interface ViewportScrollPillProps {
  readonly pane: Accessor<PaneSummarySnapshot | undefined>;
}

/**
 * Floating "Back to latest" pill aligned with `TerminalViewport.dc.html` (`state=history`, `NT-01`).
 */
export function ViewportScrollPill(props: ViewportScrollPillProps) {
  return (
    <View class="absolute bottom-3 right-3 z-10">
      {() => {
        const current = props.pane();
        if (!current || current.atBottom) {
          return null;
        }
        const paneId = current.paneId;
        return (
          <View
            testID={`terminal-scroll-latest-${paneId}`}
            role="button"
            class="rounded-full px-3 py-1"
            style={{
              backgroundColor: tokens.surfaceFloat,
              borderColor: tokens.lineHair,
            }}
            onPress={() => {
              void SigoShell.dispatch(
                JSON.stringify({
                  type: "scrollPaneToBottom",
                  paneId,
                }),
              );
            }}
          >
            <Text>Back to latest</Text>
          </View>
        );
      }}
    </View>
  );
}
