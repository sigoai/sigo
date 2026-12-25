import type { ChatTerminal } from "@sigo/conversations/client";
import { useState } from "react";
import { Text, View } from "react-native";

import { WorkingText } from "../../primitives/working-text/WorkingText.tsx";
import { TextButton } from "./ChatSteps.tsx";

/** Earlier rows, loaded as the reader nears the first one. */
export function useChatOlder(chat: ChatTerminal | undefined, more: boolean) {
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  function read() {
    if (!chat || state === "loading") return;
    setState("loading");
    chat.loadOlder().then(
      () => setState("idle"),
      () => setState("failed"),
    );
  }
  return {
    load: () => {
      if (more && state === "idle") read();
    },
    row:
      state === "loading" ? (
        <View className="min-h-[44px] items-center justify-center" key="older">
          <WorkingText>Loading earlier messages</WorkingText>
        </View>
      ) : state === "failed" ? (
        <View className="min-h-[44px] flex-row items-center justify-center gap-[12px]" key="older">
          <Text className="text-body text-fg-muted">Earlier messages did not load.</Text>
          <TextButton label="Try again" onPress={read} />
        </View>
      ) : null,
  };
}
