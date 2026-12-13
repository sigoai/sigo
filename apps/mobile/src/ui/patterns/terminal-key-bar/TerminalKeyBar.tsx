// Mobile terminal key bar (IOSTerminal board, decisions 0128 and 0129 section 4): 3 key pages, an arrow pad, and either a leading input switch (phone terminal page) or an isolated Enter button, inside glass capsules.
//
// Pressing a keycap forwards raw terminal bytes to the caller; modifiers are one-shot locks that highlight on tap and release after the next key takes effect.
// Backspace and arrow keys repeat while held and stop on release, page change, collapse, or app backgrounding. This component only emits bytes; it does not check
// control ownership or buffer bytes -- disconnects and failures are dropped by TerminalObserver and never replayed on recovery.
import { useEffect, useRef, useState } from "react";
import {
  AppState,
  Pressable,
  View,
  type AccessibilityActionEvent,
  type GestureResponderEvent,
} from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { hitSlopFor } from "../../foundation/hitTarget.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { KeyCap } from "../../primitives/key-cap/KeyCap.tsx";
import {
  encodeTerminalArrow,
  encodeTerminalKey,
  nextModifiers,
  TERMINAL_ENTER_KEY,
  TERMINAL_KEY_PAGES,
  type TerminalArrowDirection,
  type TerminalKeyDefinition,
  type TerminalKeyPage,
  type TerminalModifiers,
} from "./terminalKeys.ts";
import { DEFAULT_TERMINAL_MODES, type TerminalModes } from "./terminalModes.ts";

/** The switch glyph crossfades with the message box (IOSTerminal `overlay=switching`); instant under Reduce Motion. */
const SWITCH_FADE_IN = FadeIn.duration(motionDurations.inputSwitch);

/** Way of typing on the phone terminal page (decision 0128 section 1). */
export type TerminalInputSwitchWay = "messageBox" | "directTyping";

const SWITCH_TO = {
  messageBox: { label: "Type in terminal", icon: "keypad-outline" },
  directTyping: { label: "Use message box", icon: "text" },
} as const;

const NO_MODIFIERS: TerminalModifiers = { ctrl: false, alt: false };
const ARROW_SIZE = 36;
const ARROW_DEAD_ZONE = 5;
const REPEAT_DELAY = 350;
const REPEAT_INTERVAL = 70;

const ARROW_ACTIONS: readonly { name: TerminalArrowDirection; label: string }[] = [
  { name: "up", label: "Up arrow" },
  { name: "down", label: "Down arrow" },
  { name: "left", label: "Left arrow" },
  { name: "right", label: "Right arrow" },
];

function arrowAt(x: number, y: number): TerminalArrowDirection | undefined {
  const dx = x - ARROW_SIZE / 2;
  const dy = y - ARROW_SIZE / 2;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < ARROW_DEAD_ZONE) return undefined;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "down" : "up";
}

function isArrowAction(name: string): name is TerminalArrowDirection {
  return ARROW_ACTIONS.some((action) => action.name === name);
}

/** Normalize initial page index into 0..(count - 1); wraps negative and out-of-range values. */
function normalizePage(page: number, count: number): number {
  return ((Math.trunc(page) % count) + count) % count;
}

function clearRepeat(repeat: {
  timeout: ReturnType<typeof setTimeout> | undefined;
  interval: ReturnType<typeof setInterval> | undefined;
}): void {
  if (repeat.timeout !== undefined) clearTimeout(repeat.timeout);
  if (repeat.interval !== undefined) clearInterval(repeat.interval);
  repeat.timeout = undefined;
  repeat.interval = undefined;
}

interface TerminalKeyBarProps {
  /** Disabled when lacking input control, dimensions are unready, or disconnected; disables presses without changing layout. */
  readonly disabled?: boolean;
  /** Current terminal DECCKM / kitty keyboard modes; determines encoding for arrow keys and modified functional keys. */
  readonly modes?: TerminalModes;
  /** Receives bytes to send to the terminal; caller handles implicit takeover and dropping queued input while disconnected. */
  readonly onKeys: (bytes: readonly number[]) => void;
  /** Optional subset of key pages to display; defaults to all `TERMINAL_KEY_PAGES`. */
  readonly pages?: readonly TerminalKeyPage[] | undefined;
  /** Initial 0-based page index (defaults to page 1). Initial value only; controlled by the page button thereafter (used by Gallery to capture pages 2 / 3). */
  readonly initialPage?: number;
  /** Initial modifier locks, all off by default. Initial value only; used by Gallery to capture locked modifier states. */
  readonly initialModifiers?: TerminalModifiers;
  /**
   * Leading input switch of the phone terminal page (decision 0128 section 1): labeled for the way it switches to.
   * With it, the row matches the board and the trailing Enter key is left out (Enter comes from the keyboard Return
   * key in direct typing, and from Send with an empty message box).
   */
  readonly inputSwitch?: { readonly way: TerminalInputSwitchWay; readonly onPress: () => void };
  readonly testID?: string;
}

export function TerminalKeyBar({
  disabled = false,
  modes = DEFAULT_TERMINAL_MODES,
  onKeys,
  pages,
  initialPage = 0,
  initialModifiers = NO_MODIFIERS,
  inputSwitch,
  testID = "terminal-key-bar",
}: TerminalKeyBarProps) {
  const colors = useThemeColors();
  const activePages = pages && pages.length > 0 ? pages : TERMINAL_KEY_PAGES;
  const [rawPage, setPage] = useState(() => normalizePage(initialPage, activePages.length));
  const page = rawPage < activePages.length ? rawPage : 0;
  const [modifiers, setModifiers] = useState<TerminalModifiers>(() => initialModifiers);
  const [pressingArrow, setPressingArrow] = useState(false);
  const modifiersRef = useRef<TerminalModifiers>(initialModifiers);
  const keyRepeat = useRef<{
    timeout: ReturnType<typeof setTimeout> | undefined;
    interval: ReturnType<typeof setInterval> | undefined;
    /** Key IDs that already emitted bytes on onPressIn; skips duplicate send in onPress for the same press. */
    sentByPressIn: Set<string>;
  }>({ timeout: undefined, interval: undefined, sentByPressIn: new Set() });
  const arrowRepeat = useRef<{
    timeout: ReturnType<typeof setTimeout> | undefined;
    interval: ReturnType<typeof setInterval> | undefined;
    direction: TerminalArrowDirection | undefined;
  }>({ timeout: undefined, interval: undefined, direction: undefined });

  function setLocks(next: TerminalModifiers) {
    modifiersRef.current = next;
    setModifiers(next);
  }

  function stopKeyRepeat() {
    clearRepeat(keyRepeat.current);
  }

  function stopArrowRepeat() {
    clearRepeat(arrowRepeat.current);
    arrowRepeat.current.direction = undefined;
  }

  function stopAll() {
    stopKeyRepeat();
    stopArrowRepeat();
    keyRepeat.current.sentByPressIn.clear();
    setPressingArrow(false);
  }

  function sendKey(key: TerminalKeyDefinition) {
    if (disabled) return;
    const current = modifiersRef.current;
    const bytes = encodeTerminalKey(key, current, modes);
    setLocks(nextModifiers(key, current));
    if (bytes.length > 0) onKeys(bytes);
  }

  function sendArrow(direction: TerminalArrowDirection) {
    if (disabled) return;
    const bytes = encodeTerminalArrow(direction, modifiersRef.current, modes);
    setLocks(NO_MODIFIERS);
    onKeys(bytes);
  }

  function startArrowRepeat(direction: TerminalArrowDirection) {
    stopArrowRepeat();
    arrowRepeat.current.direction = direction;
    sendArrow(direction);
    arrowRepeat.current.timeout = setTimeout(() => {
      arrowRepeat.current.interval = setInterval(() => {
        const current = arrowRepeat.current.direction;
        if (current !== undefined) sendArrow(current);
      }, REPEAT_INTERVAL);
    }, REPEAT_DELAY);
  }

  function trackArrow(event: GestureResponderEvent) {
    const direction = arrowAt(event.nativeEvent.locationX, event.nativeEvent.locationY);
    if (direction === undefined) {
      stopArrowRepeat();
      return;
    }
    if (direction !== arrowRepeat.current.direction) startArrowRepeat(direction);
  }

  function changePage(next: number) {
    stopAll();
    setLocks(NO_MODIFIERS);
    setPage((next + activePages.length) % activePages.length);
  }

  useEffect(() => {
    if (!disabled) return;
    // Stop hold-to-repeat when disabled; pressed visual state is overridden by disabled styling without writing state back here.
    clearRepeat(keyRepeat.current);
    keyRepeat.current.sentByPressIn.clear();
    clearRepeat(arrowRepeat.current);
    arrowRepeat.current.direction = undefined;
  }, [disabled]);

  useEffect(() => {
    const keys = keyRepeat.current;
    const arrows = arrowRepeat.current;
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        clearRepeat(keyRepeat.current);
        // Backgrounding cancels the current press: clear sentByPressIn so the first press after returning to foreground is not swallowed.
        keyRepeat.current.sentByPressIn.clear();
        clearRepeat(arrowRepeat.current);
        arrowRepeat.current.direction = undefined;
        setPressingArrow(false);
      }
    });
    return () => {
      appState.remove();
      clearRepeat(keys);
      keys.sentByPressIn.clear();
      clearRepeat(arrows);
      arrows.direction = undefined;
    };
  }, []);

  function handleKeyPressIn(key: TerminalKeyDefinition) {
    if (disabled || !key.repeat) return;
    stopKeyRepeat();
    keyRepeat.current.sentByPressIn.add(key.id);
    sendKey(key);
    keyRepeat.current.timeout = setTimeout(() => {
      keyRepeat.current.interval = setInterval(() => sendKey(key), REPEAT_INTERVAL);
    }, REPEAT_DELAY);
  }

  function handleKeyPressOut() {
    stopKeyRepeat();
  }

  function handleKeyPress(key: TerminalKeyDefinition) {
    // Only skip the key that already fired during this press; other keys (multi-touch or first tap after background recovery) send normally.
    if (keyRepeat.current.sentByPressIn.delete(key.id)) return;
    sendKey(key);
  }

  const current = activePages[page] ?? activePages[0];
  const nextPage = (page + 1) % activePages.length;
  return (
    <View testID={testID} className="flex-row items-center gap-[8px]">
      {inputSwitch && (
        <Pressable
          testID={`${testID}-switch`}
          accessibilityRole="button"
          accessibilityLabel={SWITCH_TO[inputSwitch.way].label}
          onPress={inputSwitch.onPress}
          className="h-[50px] w-[50px] items-center justify-center overflow-hidden rounded-full border-[0.5px] border-line-glass active:opacity-60"
        >
          <GlassBackdrop shape="circle" />
          <Animated.View key={inputSwitch.way} entering={SWITCH_FADE_IN}>
            <Icon
              accessible={false}
              name={SWITCH_TO[inputSwitch.way].icon}
              size={22}
              color={colors.fg}
            />
          </Animated.View>
        </Pressable>
      )}
      <View
        accessibilityRole="toolbar"
        accessibilityLabel={`Terminal keys, page ${page + 1} of ${activePages.length}`}
        className="h-[84px] min-w-0 flex-1 justify-center gap-[4px] rounded-full border-[0.5px] border-line-glass px-[8px]"
      >
        <GlassBackdrop shape="capsule" />
        <View className="flex-row items-center justify-between">
          {current?.keys.map((key) => {
            const active = key.modifier !== undefined && modifiers[key.modifier];
            return (
              <KeyCap
                key={key.id}
                testID={`${testID}-${key.id}`}
                label={key.glyph}
                accessibilityLabel={key.label}
                active={active}
                disabled={disabled}
                onPress={() => handleKeyPress(key)}
                {...(key.repeat === true && {
                  onPressIn: () => handleKeyPressIn(key),
                  onPressOut: handleKeyPressOut,
                })}
              />
            );
          })}
          <View
            testID={`${testID}-arrows`}
            accessible
            accessibilityRole="button"
            accessibilityLabel="Arrow keys"
            accessibilityHint="Tap an edge or hold and drag to send up, down, left, or right arrow keys"
            accessibilityState={{ disabled }}
            accessibilityActions={ARROW_ACTIONS.map(({ name, label }) => ({
              name,
              label,
            }))}
            onAccessibilityAction={(event: AccessibilityActionEvent) => {
              const { actionName } = event.nativeEvent;
              if (isArrowAction(actionName)) sendArrow(actionName);
            }}
            onStartShouldSetResponder={() => !disabled}
            onMoveShouldSetResponder={() => !disabled}
            onResponderGrant={(event) => {
              setPressingArrow(true);
              trackArrow(event);
            }}
            onResponderMove={trackArrow}
            onResponderRelease={() => {
              setPressingArrow(false);
              stopArrowRepeat();
            }}
            onResponderTerminate={() => {
              setPressingArrow(false);
              stopArrowRepeat();
            }}
            hitSlop={hitSlopFor(36)}
            className={`h-[36px] w-[36px] items-center justify-center rounded-full ${
              pressingArrow ? "bg-fill-key-active" : "bg-fill-key"
            } ${disabled ? "opacity-40" : ""}`}
          >
            <Icon accessible={false} name="move" size={18} color={colors.fg} />
          </View>
        </View>
        <Pressable
          testID={`${testID}-page`}
          accessibilityRole="button"
          accessibilityLabel={`Terminal keys page ${page + 1} of ${activePages.length}, tap to switch to page ${nextPage + 1}`}
          onPress={() => changePage(nextPage)}
          className="h-[44px] flex-row items-center justify-center gap-[6px]"
        >
          {activePages.map((item, index) => (
            <View
              key={item.id}
              className={`h-[4px] w-[4px] rounded-full ${
                index === page ? "bg-fg-muted" : "bg-fill-key-active"
              }`}
            />
          ))}
          <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgMuted} />
        </Pressable>
      </View>
      {!inputSwitch && (
        <Pressable
          testID={`${testID}-enter`}
          accessibilityRole="button"
          accessibilityLabel="Enter"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={() => sendKey(TERMINAL_ENTER_KEY)}
          className={`h-[50px] w-[50px] items-center justify-center overflow-hidden rounded-full border-[0.5px] border-line-glass ${
            disabled ? "opacity-40" : "active:opacity-60"
          }`}
        >
          <GlassBackdrop shape="circle" />
          <Icon accessible={false} name="return-down-back" size={20} color={colors.accent} />
        </Pressable>
      )}
    </View>
  );
}
