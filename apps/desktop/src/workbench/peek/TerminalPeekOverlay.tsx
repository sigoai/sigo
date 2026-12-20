import {
  type Accessor,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  keymap,
  nativeComponent,
  reduceMotion,
  signal,
  Text,
  View,
} from "nsh";
import {
  type LayoutShellSnapshot,
  type SidebarInboxSliceVm,
  SigoInbox,
  SigoLayout,
} from "sigo-native";

import { AgentMark, IconButton, popupMenu, StatusIndicator } from "../../ui/index.ts";
import { WORKBENCH_SPRING } from "../workbench-motion.ts";
import {
  resolveAdjacentInboxTarget,
  resolveOutsideClickOutcome,
  resolvePeekFooterHints,
  resolvePeekStrip,
} from "./peek-model.ts";

const PeekSurface = nativeComponent<{
  readonly paneId: string;
  readonly visible?: boolean;
  readonly focused?: boolean;
}>("sigo.pane", { props: ["paneId", "visible", "focused"] });

export interface TerminalPeekOverlayProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly sidebarCollapsed?: Accessor<boolean>;
  readonly onBrowseInbox?: (coreId: string, terminalId: string) => void;
  readonly onDispatchIntent?: (intent: Record<string, unknown>) => void;
}

const SKELETON_WIDTHS = [
  "w-[260px]",
  "w-[340px]",
  "w-[420px]",
  "w-[300px]",
  "w-[220px]",
  "w-[380px]",
] as const;

/**
 * Floating Terminal Peek overlay aligned with `TerminalPeek.dc.html` and Decision 0083
 * (`observing`, `fitted`, `control`, `exited`, `loading`, `nested`, `menu`; `DP-064..071`, `DU-012`).
 *
 * Covers the pane stage below the tab bar with no scrim (never fill/anchored/bottom geometry)
 * so underlying pane geometry and PTY dimensions stay unchanged.
 */
export function TerminalPeekOverlay(props: TerminalPeekOverlayProps) {
  const peek = computed(() => props.layout().peek);
  const pinPreviewActive = signal(false);
  const opacityAnim = createAnimatedValue(props.layout().peek.open ? 1 : 0);
  let lastOpen = props.layout().peek.open;

  const dispatch = (intent: Record<string, unknown>) => {
    if (props.onDispatchIntent) {
      props.onDispatchIntent(intent);
      return;
    }
    void SigoLayout.dispatch(JSON.stringify(intent)).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  effect(() => {
    const open = peek().open;
    if (open === lastOpen) return;
    lastOpen = open;
    if (!open) pinPreviewActive.set(false);
    const target = open ? 1 : 0;
    if (reduceMotion()) {
      opacityAnim.set(target);
    } else {
      void opacityAnim.spring(target, WORKBENCH_SPRING);
    }
  });

  const handleBrowse = (delta: -1 | 1) => {
    const current = peek();
    const target = resolveAdjacentInboxTarget(
      props.sidebarInbox?.() ?? null,
      current.terminalId,
      delta,
    );
    if (!target) return;
    if (props.onBrowseInbox) {
      props.onBrowseInbox(target.coreId, target.terminalId);
      return;
    }
    void SigoInbox.openEntry(target.coreId, target.terminalId).catch(() => {
      // Non-fatal when Inbox service is unavailable.
    });
  };

  // Decision 0083 keyboard shortcuts: Cmd+Enter always pins; Esc & Up/Down only while Observing.
  effect(() => {
    const current = peek();
    if (!current.open) return;
    const controlled = current.controlMode === "Controlled" && !current.exited;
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
    if (!controlled) {
      bind("escape", () => dispatch({ type: "closePeek" }));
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
          onSelect: () => dispatch({ type: "copyTerminalId" }),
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
    const collapsed = props.sidebarCollapsed?.() ?? props.layout().sidebarCollapsed;
    return collapsed
      ? "absolute top-[48px] bottom-[6px] left-[6px] right-[6px]"
      : "absolute top-[48px] bottom-[6px] left-[272px] right-[6px]";
  });

  return (
    <View
      testID="terminal-peek-slot"
      class="absolute inset-0"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const current = peek();
        if (!current.open) return null;
        const controlled = current.controlMode === "Controlled" && !current.exited;
        const strip = resolvePeekStrip(current);
        const hints = resolvePeekFooterHints(current);
        const canFit = !current.loading && !current.exited && !controlled;

        return (
          <View class="absolute inset-0" style={{ pointerEvents: "box-none" }}>
            {/* Transparent click-catcher outside the pane stage when controlled (no scrim per Decision 0083). */}
            {controlled ? (
              <View
                testID="terminal-peek-outside-dismiss"
                class="absolute inset-0 bg-transparent"
                onPress={handleOutsidePress}
              />
            ) : null}

            <View
              testID="terminal-peek-dialog"
              role="dialog"
              accessibilityLabel={`${current.title || "Terminal"} peek`}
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
                  {current.title}
                </Text>
                <View
                  testID="terminal-peek-status"
                  role="status"
                  class="flex-row items-center gap-1.5"
                >
                  <StatusIndicator state={current.agentState} dotOnly />
                  <Text class="text-(--text-label) text-fg-muted select-none">
                    {current.agentState}
                  </Text>
                </View>

                {current.parentTitle.length > 0 ? (
                  <View
                    testID="terminal-peek-parent-link"
                    role="button"
                    focusable
                    accessibilityLabel={`Open parent ${current.parentTitle}`}
                    class="h-[24px] flex-row items-center gap-1.5 px-1.5 rounded-(--radius-inner) hover:bg-fill-hover cursor-default select-none"
                    onPress={() => dispatch({ type: "peekNavigateParent" })}
                  >
                    <Text class="text-(--text-label) text-fg-subtle">from</Text>
                    <Text class="text-(--text-label) text-fg-muted truncate">
                      {current.parentTitle}
                    </Text>
                  </View>
                ) : null}

                <View class="flex-1" />

                {controlled ? (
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
                  selected={current.menuOpen}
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
              {current.menuOpen ? (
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
                    accessibilityLabel={`Copy terminal ID ${current.terminalId}`}
                    class="h-[28px] flex-row items-center gap-3 px-2 rounded-(--radius-inner) bg-fill-selected hover:bg-fill-hover cursor-default select-none"
                    onPress={() => dispatch({ type: "copyTerminalId" })}
                  >
                    <Text class="flex-1 text-(--text-body) text-fg">Copy terminal ID</Text>
                    <Text class="text-(--text-caption) font-mono text-fg-muted">
                      {current.terminalId}
                    </Text>
                    <Text class="text-(--text-caption) text-fg-subtle">Cmd+.</Text>
                  </View>
                </View>
              ) : null}

              {/* 28px Status strip */}
              {strip.visible ? (
                <View
                  testID="terminal-peek-strip"
                  role="status"
                  class="h-[28px] flex-row items-center justify-between gap-2 px-3.5 border-b border-line-hair"
                >
                  <Text class="flex-1 text-(--text-label) text-fg-muted select-none">
                    {strip.text}
                  </Text>
                  {strip.right.length > 0 ? (
                    <Text class="text-(--text-label) text-fg-subtle select-none">
                      {strip.right}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {/* Body */}
              <View class="relative flex-1 bg-surface-card overflow-hidden">
                {current.loading ? (
                  <View
                    testID="terminal-peek-loading"
                    role="status"
                    accessibilityLabel="Connecting to the terminal"
                    class="flex-col gap-3 px-4 pt-[18px]"
                  >
                    {SKELETON_WIDTHS.map((widthClass) => (
                      <View
                        class={`h-[8px] ${widthClass} rounded-(--radius-capsule) bg-fill-regular`}
                      />
                    ))}
                    <Text class="text-(--text-label) text-fg-muted select-none">
                      Connecting to the terminal
                    </Text>
                  </View>
                ) : (
                  <>
                    <PeekSurface
                      paneId={current.paneId}
                      visible={current.open}
                      focused={controlled}
                      style={{ minHeight: 240 }}
                      class="flex-1"
                    />
                    {canFit ? (
                      <View
                        testID="terminal-peek-fit-toggle"
                        role="button"
                        focusable
                        accessibilityLabel={
                          current.fitMode === "fitted" ? "Actual size" : "Fit view"
                        }
                        class="absolute right-4 bottom-2 h-[28px] px-2.5 items-center justify-center rounded-(--radius-capsule) bg-surface-popover border border-line-hair hover:bg-fill-hover cursor-default select-none"
                        onPress={() => dispatch({ type: "peekToggleFit" })}
                      >
                        <Text class="text-(--text-label) text-fg">
                          {current.fitMode === "fitted" ? "Actual size" : "Fit view"}
                        </Text>
                      </View>
                    ) : null}
                  </>
                )}

                {pinPreviewActive() ? (
                  <View
                    testID="terminal-peek-drop-preview"
                    class="absolute inset-y-2 right-2 w-1/2 rounded-(--radius-card) border-2 border-accent bg-accent-dim"
                    style={{ pointerEvents: "none" }}
                  />
                ) : null}
              </View>

              {current.helpers.length > 0 ? (
                <View
                  testID="terminal-peek-helpers"
                  class="flex-row flex-wrap items-center gap-2 px-3.5 py-1.5 border-t border-line-hair"
                >
                  {current.helpers.map((helper) => (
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
                {hints.map((hint) => (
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
                {!current.loading ? (
                  <Text
                    testID="terminal-peek-dimensions"
                    class="text-(--text-caption) font-mono text-fg-subtle select-none"
                  >
                    {`${current.cols}x${current.rows}`}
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
