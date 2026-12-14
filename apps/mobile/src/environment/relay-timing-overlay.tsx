import { getPhases, subscribePhases } from "@sigo/relay/channel-client";
// oxlint-disable-next-line sigo/state -- Relay timing is a React-free diagnostics stream shared with non-UI clients.
import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";

export function RelayTimingOverlay({ environmentId }: { environmentId: string }) {
  const marks = useSyncExternalStore(
    (changed) => subscribePhases(environmentId, changed),
    () => getPhases(environmentId),
  );
  if (marks.length === 0) return null;
  return (
    <View
      accessibilityLabel="Relay timing"
      testID="RelayTimingOverlay"
      pointerEvents="none"
      className="rounded-row self-end bg-surface-grouped p-2"
    >
      {marks.map(({ phase, at }) => (
        <Text key={phase} className="text-label text-fg-muted">
          {phase} {Math.round(at)} ms
        </Text>
      ))}
    </View>
  );
}
