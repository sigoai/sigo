import { type Accessor, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type PaneSummarySnapshot, SigoShell } from "sigo-native";

import { Button, Icon, IconButton } from "../../ui/index.ts";
import { formatSearchStatus } from "../terminal-options.ts";

export interface TerminalSearchBarProps {
  readonly pane: Accessor<PaneSummarySnapshot | undefined>;
  readonly onFocusTerminal?: () => void;
}

/**
 * Floating top-right in-pane terminal search bar (`Cmd+F`) backed by native `sigo-vt` search
 * (`TerminalSearch.dc.html`, `NT-04`, `DP-103`, `DU-008`). Never changes terminal height.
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
            accessibilityLabel="Find in terminal"
            class="flex-row items-center gap-1.5 px-2.5 py-1.5 bg-surface-card border border-line-hair rounded-(--radius-card) corner-squircle"
          >
            <Icon name="search" size="xs" tone="subtle" />
            <View testID={`terminal-search-input-${paneId}`} class="w-44">
              <Input
                value={current.searchQuery}
                placeholder="Find in terminal"
                accessibilityLabel="Search terminal text"
                autoFocus
                submitBehavior="submit"
                class="h-6 px-1.5 text-(--text-body-sm) text-fg bg-transparent"
                onChange={({ value: nextQuery }: { value: string }) => {
                  void SigoShell.dispatch(
                    JSON.stringify({
                      type: "updatePaneSearch",
                      paneId,
                      query: nextQuery,
                      caseSensitive: current.searchCaseSensitive,
                    }),
                  ).catch(() => {
                    // Non-fatal in standalone fixtures.
                  });
                }}
                onSubmit={() => {
                  void SigoShell.dispatch(
                    JSON.stringify({
                      type: "navigatePaneSearch",
                      paneId,
                      direction: 1,
                    }),
                  ).catch(() => {
                    // Non-fatal in standalone fixtures.
                  });
                }}
                onKeyPress={({ key }: { key: string }) => {
                  if (key === "Escape") {
                    void SigoShell.dispatch(
                      JSON.stringify({
                        type: "setPaneSearchOpen",
                        paneId,
                        open: false,
                      }),
                    ).catch(() => {
                      // Non-fatal in standalone fixtures.
                    });
                    props.onFocusTerminal?.();
                  }
                }}
              />
            </View>
            <Text
              testID={`terminal-search-status-${paneId}`}
              role="status"
              class="text-(--text-caption) text-fg-subtle shrink-0 select-none"
            >
              {statusText}
            </Text>
            <Button
              testID={`terminal-search-case-${paneId}`}
              variant={current.searchCaseSensitive ? "secondary" : "ghost"}
              size="sm"
              selected={current.searchCaseSensitive}
              label="Aa"
              accessibilityLabel="Match case"
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "updatePaneSearch",
                    paneId,
                    query: current.searchQuery,
                    caseSensitive: !current.searchCaseSensitive,
                  }),
                ).catch(() => {
                  // Non-fatal in standalone fixtures.
                });
              }}
            />
            <IconButton
              testID={`terminal-search-prev-${paneId}`}
              icon="arrow-up"
              size="sm"
              variant="ghost"
              accessibilityLabel="Previous match"
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "navigatePaneSearch",
                    paneId,
                    direction: -1,
                  }),
                ).catch(() => {
                  // Non-fatal in standalone fixtures.
                });
              }}
            />
            <IconButton
              testID={`terminal-search-next-${paneId}`}
              icon="arrow-down"
              size="sm"
              variant="ghost"
              accessibilityLabel="Next match"
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "navigatePaneSearch",
                    paneId,
                    direction: 1,
                  }),
                ).catch(() => {
                  // Non-fatal in standalone fixtures.
                });
              }}
            />
            <IconButton
              testID={`terminal-search-close-${paneId}`}
              icon="x"
              size="sm"
              variant="ghost"
              accessibilityLabel="Close search"
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "setPaneSearchOpen",
                    paneId,
                    open: false,
                  }),
                ).catch(() => {
                  // Non-fatal in standalone fixtures.
                });
                props.onFocusTerminal?.();
              }}
            />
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
 * Floating "Back to latest" pill aligned with `TerminalViewport.dc.html` (`state=history`, `NT-01`, `DU-008`).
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
          <Button
            testID={`terminal-scroll-latest-${paneId}`}
            variant="secondary"
            size="sm"
            icon="arrow-down"
            label="Back to latest"
            accessibilityLabel="Back to latest"
            class="rounded-(--radius-capsule) bg-surface-popover border-line-hair"
            onPress={() => {
              void SigoShell.dispatch(
                JSON.stringify({
                  type: "scrollPaneToBottom",
                  paneId,
                }),
              ).catch(() => {
                // Non-fatal in standalone fixtures.
              });
            }}
          />
        );
      }}
    </View>
  );
}
