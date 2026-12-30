// Unread title: unread uses foreground color at weight 700 (matching IOSInbox / AndroidInbox boards); read uses 500 + muted. Colors come only from tokens.
import type { ReactNode } from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";

/** Screen-reader snippet for unread rows; joined into the row's accessibilityLabel. */
export const UNREAD_LABEL = "Not read";

/** Returns UNREAD_LABEL when unread, otherwise an empty string; callers join after `filter(Boolean)`. */
export function unreadLabel(unread: boolean): string {
  return unread ? UNREAD_LABEL : "";
}

export function unreadTitleClassName(unread: boolean): string {
  return unread ? "font-bold text-fg" : "font-medium text-fg-muted";
}

interface UnreadTitleProps {
  unread: boolean;
  children: ReactNode;
  /** Accepts only layout and font-size classes (flex / text-title ...); weight and color are owned by this component. */
  className?: string;
  numberOfLines?: number;
  style?: StyleProp<TextStyle>;
}

export function UnreadTitle({
  unread,
  children,
  className,
  numberOfLines,
  style,
}: UnreadTitleProps) {
  return (
    <Text
      numberOfLines={numberOfLines}
      className={`${unreadTitleClassName(unread)} ${className ?? ""}`}
      style={style}
    >
      {children}
    </Text>
  );
}
