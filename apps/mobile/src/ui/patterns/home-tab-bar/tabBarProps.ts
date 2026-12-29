import type { NativeTabsTriggerIconProps } from "expo-router/native-tabs";

/** Single item in the home bottom tab bar. */
export interface TabBarItem<Key extends string> {
  readonly key: Key;
  readonly label: string;
  readonly icon: NativeTabsTriggerIconProps;
  /** iOS: the round button beside the tabs, whose field takes the place of the bar. */
  readonly role?: "search";
  /** Badge count; hidden when 0. */
  readonly badge?: number;
  /** Screen-reader badge description, e.g. "2 needing you"; defaults to reading the number only. */
  readonly badgeLabel?: string;
}

export interface TabBarProps<Key extends string> {
  readonly items: readonly TabBarItem<Key>[];
  readonly selected: Key;
  readonly onSelect: (key: Key) => void;
}

/** Badge display text: caps values over 99 as "99+". */
export function badgeText(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** Screen-reader label for the tab: appends the badge description when present. */
export function tabAccessibilityLabel(item: TabBarItem<string>): string {
  const count = item.badge ?? 0;
  if (count === 0) return item.label;
  return `${item.label}, ${item.badgeLabel ?? badgeText(count)}`;
}
