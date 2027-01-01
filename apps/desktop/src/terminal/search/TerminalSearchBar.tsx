import {
  type Accessor,
  cleanup,
  computed,
  effect,
  keymap,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import { Input } from "nsh/base";
import type { ShellCommand } from "sigo-native";
import { type PaneSummarySnapshot, SigoShell } from "sigo-native";

import { defaultNshKeystrokes } from "../../shortcuts/nsh-keymap.ts";
import { Button, glassClass, glassStyle, Icon, IconButton } from "../../ui/index.ts";
import { formatSearchStatus } from "../terminal-options.ts";

/** Enter alone is the field's own submit. */
const NEXT_KEYS = defaultNshKeystrokes("search-next").filter((key) => key !== "enter");
const PREVIOUS_KEYS = defaultNshKeystrokes("search-previous");

export interface TerminalSearchBarProps {
  readonly pane: Accessor<PaneSummarySnapshot | undefined>;
  readonly onFocusTerminal?: () => void;
  /** The search field gained or lost the keyboard. */
  readonly onFocusChange?: (focused: boolean) => void;
}

/**
 * Floating top-right in-pane terminal search bar (`Cmd+F`) backed by native `sigo-vt` search
 * (`TerminalSearch.dc.html`, `NT-04`, `DP-103`, `DU-008`). Never changes terminal height.
 *
 * Every match update publishes a new pane snapshot, so only `searchOpen` may mount the field:
 * mounting it anew would move the caret and lose what the user types.
 */
export function TerminalSearchBar(props: TerminalSearchBarProps) {
  const open = computed(() => props.pane()?.search.open ?? false);
  return (
    <View class="absolute top-2 right-2 z-10">
      {open() ? <TerminalSearchControls {...props} /> : null}
    </View>
  );
}

type PaneCommand<T = Extract<ShellCommand, { paneId: string }>> = T extends { paneId: string }
  ? Omit<T, "paneId">
  : never;

function TerminalSearchControls(props: TerminalSearchBarProps) {
  const paneId = computed(() => props.pane()?.paneId ?? "");
  const caseSensitive = computed(() => props.pane()?.search.caseSensitive ?? false);
  const status = computed(() => {
    const pane = props.pane();
    return pane
      ? formatSearchStatus(pane.search.query, pane.search.matchTotal, pane.search.activeIndex)
      : "";
  });
  // The field owns its text: the snapshot answers one keystroke late.
  const query = signal(untracked(() => props.pane()?.search.query ?? ""));

  const dispatch = (intent: PaneCommand) => {
    void SigoShell.dispatch({ ...intent, paneId: paneId() }).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };
  const search = (next: { query?: string; caseSensitive?: boolean }) =>
    dispatch({
      type: "updatePaneSearch",
      query: query(),
      caseSensitive: caseSensitive(),
      ...next,
    });
  const navigate = (direction: 1 | -1) => dispatch({ type: "navigatePaneSearch", direction });
  const focused = signal(false);
  effect(() => {
    if (!focused()) return;
    // The focused terminal takes these keys itself (`terminal_keys.rs`).
    const options = { when: "always", repeat: true, forFocus: true } as const;
    const unbind = [
      ...NEXT_KEYS.map((key) => keymap.bind(key, () => navigate(1), options)),
      ...PREVIOUS_KEYS.map((key) => keymap.bind(key, () => navigate(-1), options)),
    ];
    cleanup(() => {
      for (const dispose of unbind) dispose();
    });
  });
  const close = () => {
    dispatch({ type: "setPaneSearchOpen", open: false });
    props.onFocusTerminal?.();
  };

  return (
    <View
      testID={`terminal-search-${paneId()}`}
      role="search"
      accessibilityLabel="Find in terminal"
      class={`flex-row items-center gap-1.5 px-2.5 py-1.5 ${glassClass("bg-surface-card border border-line-hair")} rounded-(--radius-card) corner-squircle`}
      style={glassStyle()}
    >
      <Icon name="search" size="xs" tone="subtle" />
      <View testID={`terminal-search-input-${paneId()}`} class="w-44">
        <Input
          value={query()}
          placeholder="Find in terminal"
          accessibilityLabel="Search terminal text"
          autoFocus
          submitBehavior="submit"
          class="h-6 px-1.5 text-(--text-label) text-fg bg-transparent"
          onChange={({ value }: { value: string }) => {
            query.set(value);
            search({ query: value });
          }}
          onFocus={() => {
            focused.set(true);
            props.onFocusChange?.(true);
          }}
          onBlur={() => {
            focused.set(false);
            props.onFocusChange?.(false);
          }}
          onSubmit={() => navigate(1)}
          onKeyPress={({ key }: { key: string }) => {
            if (key === "Escape") close();
          }}
        />
      </View>
      <Text
        testID={`terminal-search-status-${paneId()}`}
        role="status"
        class="text-(--text-caption) text-fg-subtle shrink-0 select-none"
      >
        {status()}
      </Text>
      <Button
        testID={`terminal-search-case-${paneId()}`}
        variant={caseSensitive() ? "secondary" : "ghost"}
        size="sm"
        selected={caseSensitive()}
        label="Aa"
        accessibilityLabel="Match case"
        onPress={() => search({ caseSensitive: !caseSensitive() })}
      />
      <IconButton
        testID={`terminal-search-prev-${paneId()}`}
        icon="arrow-up"
        size="sm"
        variant="ghost"
        accessibilityLabel="Previous match"
        onPress={() => navigate(-1)}
      />
      <IconButton
        testID={`terminal-search-next-${paneId()}`}
        icon="arrow-down"
        size="sm"
        variant="ghost"
        accessibilityLabel="Next match"
        onPress={() => navigate(1)}
      />
      <IconButton
        testID={`terminal-search-close-${paneId()}`}
        icon="x"
        size="sm"
        variant="ghost"
        accessibilityLabel="Close search"
        onPress={close}
      />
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
        if (!current || current.viewport.atBottom) {
          return null;
        }
        const paneId = current.paneId;
        return (
          <View
            class={`rounded-(--radius-capsule) ${glassClass("bg-surface-popover")}`}
            style={glassStyle()}
          >
            <Button
              testID={`terminal-scroll-latest-${paneId}`}
              variant="ghost"
              size="sm"
              icon="arrow-down"
              label="Back to latest"
              accessibilityLabel="Back to latest"
              class="rounded-(--radius-capsule)"
              onPress={() => {
                void SigoShell.dispatch({
                  type: "scrollPaneToBottom",
                  paneId,
                }).catch(() => {
                  // Non-fatal in standalone fixtures.
                });
              }}
            />
          </View>
        );
      }}
    </View>
  );
}
