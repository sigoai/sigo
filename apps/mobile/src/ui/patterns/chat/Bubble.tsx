// Text bubble: primary-filled and right-aligned for mine, gray-filled for theirs; depends only on `mine` and status, not on any context.
import type { ReactNode } from "react";
import { View } from "react-native";

const BUBBLE_RADIUS = "rounded-[22px]";

export function Bubble({
  mine,
  dimmed = false,
  italic = false,
  testID,
  children,
}: {
  readonly mine: boolean;
  /** Sending: semi-transparent. */
  readonly dimmed?: boolean;
  /** Placeholder copy uses italic. */
  readonly italic?: boolean;
  readonly testID?: string;
  readonly children: ReactNode;
}) {
  return (
    <View
      testID={testID}
      className={`gap-[8px] ${BUBBLE_RADIUS} px-gutter ${
        mine
          ? "max-w-[78%] self-end bg-fill-primary py-[10px]"
          : "max-w-[88%] self-start bg-surface-card py-[12px]"
      } ${dimmed ? "opacity-60" : ""} ${italic ? "italic" : ""}`}
    >
      {children}
    </View>
  );
}
