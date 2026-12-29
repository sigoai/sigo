import { Platform, Text, View } from "react-native";

import { openLink } from "../platform/open-link.ts";
import { Button } from "../ui/index.ts";

const storeUrl =
  Platform.OS === "ios"
    ? "https://apps.apple.com/app/id6845472106"
    : "https://play.google.com/store/apps/details?id=sh.sigo.app";

export function TaskOpenError({
  kind,
  updateRequired,
  retry,
}: {
  kind: "Task" | "Document";
  updateRequired: boolean;
  retry: () => void;
}) {
  return (
    <View className="mt-4 gap-3">
      <Text accessibilityRole="alert" className="text-body text-fg">
        {updateRequired
          ? "Update Sigo to open this " + kind
          : "Could not open this " + kind + ". Check your connection and try again."}
      </Text>
      {updateRequired ? (
        <Button
          testID="task-update"
          variant="secondary"
          onPress={() => void openLink(storeUrl)}
        >
          Update Sigo
        </Button>
      ) : (
        <Button variant="secondary" onPress={retry}>
          Try again
        </Button>
      )}
    </View>
  );
}
