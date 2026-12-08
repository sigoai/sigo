// Centered loading panel: spinner + optional label placeholder while layout is unresolved.
import { Text, View } from "react-native";

import { Spinner } from "../../primitives/spinner/Spinner.tsx";

interface LoadingPanelProps {
  readonly testID?: string;
  /** Single-line label below the spinner, also used as accessibility label; if omitted, only the spinner renders and screen readers announce "Loading...". */
  readonly label?: string;
  readonly fill?: boolean;
}

export function LoadingPanel({ testID, label, fill = false }: LoadingPanelProps) {
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? "Loading…"}
      accessibilityState={{ busy: true }}
      className={`items-center gap-2 ${fill ? "flex-1 justify-center px-8" : "px-4 py-10"}`}
    >
      <Spinner />
      {label === undefined ? null : (
        <Text className="text-center text-label font-normal text-fg-muted">{label}</Text>
      )}
    </View>
  );
}
