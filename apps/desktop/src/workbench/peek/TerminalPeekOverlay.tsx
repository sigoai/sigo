import {
  type Accessor,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  keymap,
  reduceMotion,
  signal,
  Text,
  View,
} from "nsh";
import type { LayoutCommand } from "sigo-native";
import {
  type TerminalTargetVm,
  type LayoutShellSnapshot,
  type SidebarInboxSliceVm,
  SigoInbox,
  SigoLayout,
  SigoShell,
} from "sigo-native";

import type { ShellSignals } from "../../shell/shell-signals.ts";
import { terminalInFront } from "../../shell/terminal-ref.ts";
import type { PaneSurfaceHandle } from "../../terminal/index.ts";
import {
  AGENT_STATE_WORDS,
  AgentMark,
  agentMarkState,
  IconButton,
  popupMenu,
  StateMark,
  toast,
} from "../../ui/index.ts";
import { PaneApprovalBar } from "../chrome/PaneApprovalBar.tsx";
import { copyTerminalId } from "../copy-terminal-id.ts";
import { WORKBENCH_SPRING } from "../workbench-motion.ts";
import {
  resolveAdjacentInboxTarget,
  resolveOutsideClickOutcome,
  resolvePeekFooterHints,
  resolvePeekStrip,
} from "./peek-model.ts";
import { TerminalPeekBody } from "./TerminalPeekBody.tsx";

const NO_TERMINAL = { environmentId: "", coreId: "", terminalId: "" };

export interface TerminalPeekOverlayProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot: ShellSignals;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly sidebarCollapsed: Accessor<boolean>;
  readonly onBrowseInbox?: (target: TerminalTargetVm) => void;
  readonly onDispatchIntent?: (intent: LayoutCommand) => void;
}

/**
 * Floating Terminal Peek overlay aligned with `TerminalPeek.dc.html` and Decision 0083
 * (`observing`, `fitted`, `control`, `exited`, `loading`, `nested`, `menu`; `DP-064..071`, `DU-012`).
 *
 * Covers the pane stage below the tab bar with no scrim (never fill/anchored/bottom geometry)
 * so underlying pane geometry and PTY dimensions stay unchanged.
 */
export function TerminalPeekOverlay(props: TerminalPeekOverlayProps) {
  const peek = computed(() => props.layout().peek);
  const open = computed(() => peek().open);
  const mark = computed(() => agentMarkState(peek().agentState));
  const loading = computed(() => peek().terminal.kind === "loading");
  const menuOpen = computed(() => peek().menuOpen);
  const controlled = computed(
    () => peek().controlMode === "Controlled" && peek().terminal.kind !== "exited",
  );
  const hasParent = computed(() => peek().parentTitle.length > 0);
  const hasHelpers = computed(() => peek().helpers.length > 0);
  const strip = computed(() => resolvePeekStrip(peek()));
  const stripVisible = computed(() => strip().visible);
  const hints = computed(() => resolvePeekFooterHints(peek()));
  const pane = computed(() =>
    props.snapshot.panes().find((entry) => entry.paneId === peek().paneId),
  );
  const searchOpen = computed(() => pane()?.search.open ?? false);
  const searchFocused = signal(false);
  const searchHoldsKeys = computed(() => searchOpen() && searchFocused());
  const pinPreviewActive = signal(false);
  const surface = signal<PaneSurfaceHandle | undefined>(undefined);
  const opacityAnim = createAnimatedValue(props.layout().peek.open ? 1 : 0);
  let lastOpen = props.layout().peek.open;

  const dispatch = (intent: LayoutCommand) => {
    if (props.onDispatchIntent) {
      props.onDispatchIntent(intent);
      return;
    }
    void SigoLayout.dispatch(intent).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  const focusTerminal = () => surface()?.command("focus", {});

  effect(() => {
    const next = open();
    if (next === lastOpen) return;
    lastOpen = next;
    if (!next) pinPreviewActive.set(false);
    const target = next ? 1 : 0;
    if (reduceMotion()) {
      opacityAnim.set(target);
    } else {
      void opacityAnim.spring(target, WORKBENCH_SPRING);
    }
  });

  const handleBrowse = (delta: -1 | 1) => {
    const target = resolveAdjacentInboxTarget(
      props.sidebarInbox?.() ?? null,
      terminalInFront(props.layout()),
      delta,
    );
    if (!target) return;
    if (props.onBrowseInbox) {
      props.onBrowseInbox(target);
      return;
    }
    void SigoInbox.openEntry(target).catch(() =>
      toast({
        title: "Could not open the terminal. Check its Computer and try again.",
        tone: "danger",
      }),
    );
  };

  const closeSearch = () => {
    void SigoShell.dispatch({
      type: "setPaneSearchOpen",
      paneId: peek().paneId,
      open: false,
    }).catch(() => {
      // Non-fatal in standalone fixtures.
    });
    focusTerminal();
  };

  // Decision 0083 keyboard shortcuts: Cmd+Enter always pins; Esc & Up/Down only while Observing.
  effect(() => {
    if (!open()) return;
    const disposers: Array<() => void> = [];
    const bind = (chord: string, fn: () => void) => {
      try {
        disposers.push(
          keymap.bind(chord, fn, { when: "always", repeat: false, overFocused: true }),
        );
      } catch {
        // Non-fatal in headless test environments.
      }
    };
    bind("cmd+enter", () => dispatch({ type: "pinPeek", direction: "right" }));
    // The search field keeps its own Escape and arrows.
    if (!controlled() && !searchHoldsKeys()) {
      bind("escape", () => (searchOpen() ? closeSearch() : dispatch({ type: "closePeek" })));
      bind("up", () => handleBrowse(-1));
      bind("down", () => handleBrowse(1));
    }
    cleanup(() => {
      for (const unbind of disposers) unbind();
    });
  });

  const handleMoreActions = () => {
    const current = peek();
    void popupMenu(
      [
        {
          id: "peek-copy-terminal-id",
          label: `Copy terminal ID (${current.terminalId})`,
          icon: "copy",
          shortcut: "Cmd+.",
          onSelect: () => copyTerminalId(current.terminalId),
        },
      ],
      { menuId: "terminal-peek-more" },
    );
    dispatch({ type: "peekToggleMenu" });
  };

  const handleOutsidePress = () => {
    const outcome = resolveOutsideClickOutcome(false);
    if (outcome.closePeek) {
      dispatch({ type: "closePeek" });
    }
  };

  const insetClass = computed(() => {
    return props.sidebarCollapsed()
      ? "absolute top-[8px] bottom-[8px] left-[8px] right-[8px]"
      : "absolute top-[8px] bottom-[8px] left-[264px] right-[8px]";
  });

  return (
    <View
      testID="terminal-peek-slot"
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        if (!open()) return null;

        return (
          <View class="absolute inset-0" style={{ pointerEvents: "box-none" }}>
            {/* Closes on a click outside when controlled (no scrim per Decision 0083). A click in the
                sidebar goes where its row says instead. */}
            {controlled() ? (
              <View
                testID="terminal-peek-outside-dismiss"
                class={`absolute inset-y-0 right-0 bg-transparent ${props.sidebarCollapsed() ? "left-0" : "left-[264px]"}`}
                onPress={handleOutsidePress}
              />
            ) : null}

            <View
              testID="terminal-peek-dialog"
              role="dialog"
              accessibilityLabel={`${peek().title || "Terminal"} peek`}
              class={`${insetClass()} flex-col bg-surface-modal border border-line-overlay rounded-(--radius-card) corner-squircle overflow-hidden`}
              style={{ opacity: opacityAnim }}
            >
              {/* 40px Header */}
              <View
                testID="terminal-peek-header"
                class="h-[40px] flex-row items-center gap-2 pl-3.5 pr-2 border-b border-line-hair"
              >
                <AgentMark agent="codex" size="md" />
                <Text
                  testID="terminal-peek-title"
                  class="text-(--text-body) font-semibold text-fg select-none truncate"
                >
                  {peek().title}
                </Text>
                <View
                  testID="terminal-peek-status"
                  role="status"
                  class="flex-row items-center gap-1.5"
                >
                  {() => {
                    const state = mark();
                    return state ? <StateMark state={state} labelled /> : null;
                  }}
                  <Text class="text-(--text-label) text-fg-muted select-none">
                    {mark() === "working" ? AGENT_STATE_WORDS.working : peek().agentState}
                  </Text>
                </View>

                {hasParent() ? (
                  <View
                    testID="terminal-peek-parent-link"
                    role="button"
                    focusable
                    accessibilityLabel={`Open parent ${peek().parentTitle}`}
                    class="h-[24px] flex-row items-center gap-1.5 px-1.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default select-none"
                    onPress={() => dispatch({ type: "peekNavigateParent" })}
                  >
                    <Text class="text-(--text-label) text-fg-subtle">from</Text>
                    <Text class="text-(--text-label) text-fg-muted truncate">
                      {peek().parentTitle}
                    </Text>
                  </View>
                ) : null}

                <View class="flex-1" />

                {controlled() ? (
                  <Text
                    testID="terminal-peek-viewer-label"
                    class="text-(--text-label) text-fg-subtle select-none"
                  >
                    You took control
                  </Text>
                ) : null}

                <View
                  testID="terminal-peek-pin"
                  role="button"
                  focusable
                  accessibilityLabel="Open as pane"
                  class="h-[28px] flex-row items-center gap-2 px-3 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                  onFocus={() => pinPreviewActive.set(true)}
                  onBlur={() => pinPreviewActive.set(false)}
                  onPress={() => dispatch({ type: "pinPeek", direction: "right" })}
                >
                  <Text class="text-(--text-body-sm) font-medium text-fg">Open as pane</Text>
                  <Text class="text-(--text-caption) text-fg-subtle">Cmd+Enter</Text>
                </View>

                <IconButton
                  icon="more-horizontal"
                  size="md"
                  variant="ghost"
                  selected={peek().menuOpen}
                  accessibilityLabel="More actions"
                  testID="terminal-peek-more"
                  onPress={handleMoreActions}
                />

                <IconButton
                  icon="x"
                  size="md"
                  variant="ghost"
                  accessibilityLabel="Close peek"
                  testID="terminal-peek-close"
                  onPress={() => dispatch({ type: "closePeek" })}
                />
              </View>

              {/* Inline fallback menu for conformance & keyboard parity */}
              {menuOpen() ? (
                <View
                  testID="terminal-peek-menu"
                  role="menu"
                  accessibilityLabel="More actions"
                  class="absolute top-[38px] right-[44px] z-10 w-[248px] p-1.5 bg-surface-popover border border-line-hair rounded-(--radius-card) corner-squircle"
                >
                  <View
                    testID="terminal-peek-copy-id"
                    role="menuitem"
                    focusable
                    accessibilityLabel={`Copy terminal ID ${peek().terminalId}`}
                    class="h-[28px] flex-row items-center gap-3 px-2 rounded-(--radius-inner) bg-fill-selected hover:bg-fill-hover cursor-default select-none"
                    onPress={() => copyTerminalId(peek().terminalId)}
                  >
                    <Text class="flex-1 text-(--text-body) text-fg">Copy terminal ID</Text>
                    <Text class="text-(--text-caption) font-mono text-fg-muted">
                      {peek().terminalId}
                    </Text>
                    <Text class="text-(--text-caption) text-fg-subtle">Cmd+.</Text>
                  </View>
                </View>
              ) : null}

              {/* 28px Status strip */}
              {stripVisible() ? (
                <View
                  testID="terminal-peek-strip"
                  role="status"
                  class="h-[28px] flex-row items-center justify-between gap-2 px-3.5 border-b border-line-hair"
                >
                  <Text class="flex-1 text-(--text-label) text-fg-muted select-none">
                    {strip().text}
                  </Text>
                  {strip().right.length > 0 ? (
                    <Text class="text-(--text-label) text-fg-subtle select-none">
                      {strip().right}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              <TerminalPeekBody
                peek={peek}
                pane={pane}
                pinPreview={pinPreviewActive}
                onSurface={(node) => surface.set(node)}
                onFocusTerminal={focusTerminal}
                onSearchFocusChange={(focused) => searchFocused.set(focused)}
                onToggleFit={() => dispatch({ type: "peekToggleFit" })}
              />

              <PaneApprovalBar
                paneId="peek"
                terminal={() => terminalInFront(props.layout()) ?? NO_TERMINAL}
                shown={open}
                {...(props.sidebarInbox && { inbox: props.sidebarInbox })}
              />

              {hasHelpers() ? (
                <View
                  testID="terminal-peek-helpers"
                  class="flex-row flex-wrap items-center gap-2 px-3.5 py-1.5 border-t border-line-hair"
                >
                  {peek().helpers.map((helper) => (
                    <View
                      testID={`terminal-peek-helper-${helper.terminalId}`}
                      role="button"
                      focusable
                      accessibilityLabel={`Browse helper ${helper.title}`}
                      class="px-2 py-1 rounded-(--radius-row) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
                      onPress={() =>
                        dispatch({
                          type: "peekBrowseHelper",
                          terminalId: helper.terminalId,
                          title: helper.title,
                        })
                      }
                    >
                      <Text class="text-(--text-label) text-fg">{helper.title}</Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {/* 30px Footer */}
              <View
                testID="terminal-peek-footer"
                class="h-[30px] flex-row items-center gap-3.5 px-3.5 border-t border-line-hair"
              >
                {hints().map((hint) => (
                  <View class="flex-row items-center gap-1.5">
                    <View class="h-[18px] px-1.5 items-center justify-center rounded-(--radius-capsule) bg-fill-regular">
                      <Text class="text-(--text-caption) text-fg-muted select-none">
                        {hint.key}
                      </Text>
                    </View>
                    <Text class="text-(--text-caption) text-fg-subtle select-none">
                      {hint.label}
                    </Text>
                  </View>
                ))}
                <View class="flex-1" />
                {!loading() ? (
                  <Text
                    testID="terminal-peek-dimensions"
                    class="text-(--text-caption) font-mono text-fg-subtle select-none"
                  >
                    {`${peek().cols}x${peek().rows}`}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
