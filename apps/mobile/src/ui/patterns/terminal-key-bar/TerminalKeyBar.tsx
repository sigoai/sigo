// Mobile terminal key bar (IOSTerminal board, decision 0200): a glass capsule with three pages of keys that swipe
// sideways, or all keys in one row where there is room, and a second capsule with Enter, the keyboard button and the message box button.
//
// Pure presentation: it reports which key was pressed. The caller encodes it, owns the modifier locks (they also apply
// to the system keyboard and the arrow pad) and decides about control and connection.
import { Fragment, useRef, useState, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { KeyCap } from "../../primitives/key-cap/KeyCap.tsx";
import {
  NO_TERMINAL_MODIFIERS,
  TERMINAL_ENTER_KEY,
  TERMINAL_KEY_PAGES,
  type TerminalKeyDefinition,
  type TerminalKeyPage,
  type TerminalModifiers,
} from "./terminalKeys.ts";
import { useKeyRepeat } from "./useKeyRepeat.ts";

/** From this width of the bar, all keys stand in one row (rule T12). */
const ONE_ROW_WIDTH = 760;
/** Space between the capsule's edge and its first and last key. */
const PAGE_INSET = 6;

export interface TerminalKeyBarProps {
  /** No input control possible right now: keys dim and send nothing; the layout stays. */
  readonly disabled?: boolean;
  readonly modifiers?: TerminalModifiers;
  readonly onKey: (key: TerminalKeyDefinition) => void;
  /** Pages to show; defaults to all. */
  readonly pages?: readonly TerminalKeyPage[] | undefined;
  /** Whether the arrow pad is open, and the key that opens it (its center in the bar, from the bar's left edge). */
  readonly arrowsOpen?: boolean;
  readonly onArrows: (centerX: number) => void;
  /** Enter key; left out while the system keyboard or the message box offers one. */
  readonly enter?: boolean;
  readonly keyboardUp: boolean;
  readonly onToggleKeyboard: () => void;
  readonly messageBoxOpen: boolean;
  readonly onToggleMessageBox: () => void;
  readonly testID?: string;
}

export function TerminalKeyBar({
  disabled = false,
  modifiers = NO_TERMINAL_MODIFIERS,
  onKey,
  pages,
  arrowsOpen = false,
  onArrows,
  enter = false,
  keyboardUp,
  onToggleKeyboard,
  messageBoxOpen,
  onToggleMessageBox,
  testID = "terminal-key-bar",
}: TerminalKeyBarProps) {
  const colors = useThemeColors();
  const [oneRow, setOneRow] = useState(false);
  const given = pages && pages.length > 0 ? pages : TERMINAL_KEY_PAGES;
  const shown = oneRow ? [{ id: "all", keys: given.flatMap(({ keys }) => keys) }] : given;
  const [width, setWidth] = useState(0);
  const [scrolledPage, setPage] = useState(0);
  const page = Math.min(scrolledPage, shown.length - 1);
  const pager = useRef<{ scrollTo(options: { x: number; animated: boolean }): void }>(null);
  const repeat = useKeyRepeat();

  function resize({ nativeEvent }: LayoutChangeEvent) {
    const next = nativeEvent.layout.width;
    if (next === width) return;
    setWidth(next);
    // The offset is in points, so the same page starts elsewhere once the capsule grows or shrinks.
    pager.current?.scrollTo({ x: page * next, animated: false });
  }

  function settle({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    if (width > 0) setPage(Math.round(nativeEvent.contentOffset.x / width));
  }

  function press(key: TerminalKeyDefinition, index: number, count: number) {
    if (key.arrows) onArrows(PAGE_INSET + ((width - 2 * PAGE_INSET) * (index + 0.5)) / count);
    else onKey(key);
  }

  const actions: readonly { id: string; label: string; icon: IconName; run: () => void }[] = [
    keyboardUp
      ? {
          id: "keyboard",
          label: "Hide keyboard",
          icon: "chevron-down-circle-outline",
          run: onToggleKeyboard,
        }
      : { id: "keyboard", label: "Show keyboard", icon: "keypad-outline", run: onToggleKeyboard },
    {
      id: "message-box",
      label: messageBoxOpen ? "Close message box" : "Open message box",
      icon: "create-outline",
      run: onToggleMessageBox,
    },
  ];

  return (
    <View
      testID={testID}
      className="flex-row items-center gap-[8px]"
      onLayout={({ nativeEvent }) => {
        const next = nativeEvent.layout.width >= ONE_ROW_WIDTH;
        if (next === oneRow) return;
        setOneRow(next);
        setPage(0);
      }}
    >
      <View
        accessibilityRole="toolbar"
        accessibilityLabel={
          shown.length > 1 ? `Terminal keys, page ${page + 1} of ${shown.length}` : "Terminal keys"
        }
        onLayout={resize}
        testID={`${testID}-keys`}
        className="h-[48px] min-w-0 flex-1 overflow-hidden rounded-full border-[0.5px] border-line-glass"
      >
        <GlassBackdrop shape="capsule" />
        <ScrollView
          // Another set of pages starts at its first one.
          key={oneRow ? "row" : "pages"}
          ref={pager as never}
          testID={`${testID}-pager`}
          horizontal
          pagingEnabled
          bounces={shown.length > 1}
          showsHorizontalScrollIndicator={false}
          // A key press must not close the keyboard it sits on.
          keyboardShouldPersistTaps="always"
          scrollEventThrottle={16}
          onScroll={settle}
        >
          {shown.map((item) => (
            <View
              key={item.id}
              style={{ width, paddingHorizontal: PAGE_INSET }}
              className="h-[48px] flex-row items-start"
            >
              {item.keys.map((key, index) => (
                <KeyCap
                  key={key.id}
                  testID={`${testID}-${key.id}`}
                  label={key.glyph}
                  accessibilityLabel={key.label}
                  active={key.arrows ? arrowsOpen : key.modifier ? modifiers[key.modifier] : false}
                  disabled={disabled}
                  onPress={() => press(key, index, item.keys.length)}
                  {...(key.arrows && { icon: "move" as const })}
                  {...(key.repeat && {
                    onLongPress: () => repeat.start(() => onKey(key)),
                    onPressOut: repeat.stop,
                  })}
                />
              ))}
            </View>
          ))}
        </ScrollView>
        {shown.length > 1 && (
          <View
            pointerEvents="none"
            className="absolute inset-x-0 bottom-[5px] flex-row justify-center gap-[4px]"
          >
            {shown.map((item, index) => (
              <View
                key={item.id}
                className={`h-[3px] w-[3px] rounded-full ${index === page ? "bg-fg" : "bg-fill-key-active"}`}
              />
            ))}
          </View>
        )}
      </View>
      <View className="h-[48px] flex-row items-center overflow-hidden rounded-full border-[0.5px] border-line-glass">
        <GlassBackdrop shape="capsule" />
        {enter && (
          <>
            <Action
              testID={`${testID}-enter`}
              label={TERMINAL_ENTER_KEY.label}
              disabled={disabled}
              onPress={() => onKey(TERMINAL_ENTER_KEY)}
            >
              <Icon accessible={false} name="return-up-back" size={20} color={colors.accent} />
            </Action>
            <View className="h-[20px] w-[0.5px] bg-line" />
          </>
        )}
        {actions.map((action, index) => (
          <Fragment key={action.id}>
            {index > 0 && <View className="h-[20px] w-[0.5px] bg-line" />}
            <Action
              testID={`${testID}-${action.id}`}
              label={action.label}
              {...(action.id === "message-box" && { expanded: messageBoxOpen })}
              onPress={action.run}
            >
              <Icon accessible={false} name={action.icon} size={20} color={colors.fg} />
            </Action>
          </Fragment>
        ))}
      </View>
    </View>
  );
}

function Action({
  testID,
  label,
  disabled = false,
  expanded,
  onPress,
  children,
}: {
  readonly testID: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, ...(expanded !== undefined && { expanded }) }}
      disabled={disabled}
      onPress={onPress}
      className={`h-[48px] w-[44px] items-center justify-center ${disabled ? "opacity-40" : "active:opacity-60"}`}
    >
      {children}
    </Pressable>
  );
}
