// Centered loading panel: spinner + optional label placeholder while layout is unresolved. It shows after 300 ms.
import { Text, View } from "react-native";

import { Spinner } from "../../primitives/spinner/Spinner.tsx";
import { SKELETON_AFTER_MS, useAfter } from "../chat-thread/useAfter.ts";

interface LoadingPanelProps {
  readonly testID?: string;
  /** Single-line label below the spinner, also used as accessibility label; if omitted, only the spinner renders and screen readers announce "Loading...". */
  readonly label?: string;
  readonly fill?: boolean;
}

export function LoadingPanel({ testID, label, fill = false }: LoadingPanelProps) {
  const visible = useAfter(SKELETON_AFTER_MS, "loading");
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? "Loading…"}
      accessibilityState={{ busy: true }}
      className={`items-center gap-2 ${visible ? "" : "opacity-0"} ${fill ? "flex-1 justify-center px-8" : "px-4 py-10"}`}
    >
      <Spinner />
      {label === undefined ? null : (
        <Text className="text-center text-label font-normal text-fg-muted">{label}</Text>
      )}
    </View>
  );
}
