// Bottom-of-list "Load more" button: triggered by user tap, not automatic scroll-to-bottom.
import { View } from "react-native";

import { Button } from "../../primitives/button/Button.tsx";

interface LoadMoreButtonProps {
  /** Number of remaining hidden items; renders nothing when <= 0. */
  readonly remaining: number;
  readonly onPress: () => void;
  readonly testID?: string | undefined;
}

export function LoadMoreButton({ remaining, onPress, testID }: LoadMoreButtonProps) {
  if (remaining <= 0) return null;
  return (
    <View className="mt-2.5">
      <Button full size="regular" variant="secondary" testID={testID} onPress={onPress}>
        {`Load more · ${remaining} remaining`}
      </Button>
    </View>
  );
}
