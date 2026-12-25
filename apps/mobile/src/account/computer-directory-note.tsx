import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { elapsed } from "../inbox/inbox-view.ts";
import { useNow } from "../inbox/use-now.ts";
import { Button, Card, Skeleton } from "../ui/index.ts";

// What the Computers page says about its own list (board IOSSpaces: noConnection, loading, waitingLong).

/** A list that is this late gets a sentence and a way to try again. */
const LATE_MS = 10_000;
/** A list that comes at once shows no shape first (rule M10). */
const SHAPE_MS = 300;

function useAfter(ms: number): boolean {
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setPassed(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return passed;
}

export function DirectoryNote({
  readAt,
  failed,
  checking,
  onRetry,
}: {
  /** When the list on the page was read; undefined while there is none. */
  readonly readAt: number | undefined;
  readonly failed: boolean;
  readonly checking: boolean;
  readonly onRetry: () => void;
}) {
  const now = useNow();
  const late = useAfter(LATE_MS);
  if (readAt !== undefined ? !failed : !failed && !late) return null;
  const age = readAt === undefined ? "" : elapsed(readAt, now);
  return (
    <View style={styles.note} testID="computers-note">
      <Text accessibilityLiveRegion="polite" className="px-1 text-body text-fg-muted">
        {readAt === undefined
          ? "Your computers have not answered yet. Sigo keeps trying."
          : `No connection. This is from ${age === "just now" ? "just now" : `${age} ago`}.`}
      </Text>
      {readAt === undefined && (
        <Button variant="secondary" loading={checking} onPress={onRetry} testID="computers-retry">
          Try again
        </Button>
      )}
    </View>
  );
}

const SHAPES = [
  { heading: 104, rows: [120, 156, 96] },
  { heading: 84, rows: [140, 88] },
] as const;

/** The page's own shape while the first list is read. */
export function DirectoryShape() {
  if (!useAfter(SHAPE_MS)) return null;
  return (
    <View accessible accessibilityLabel="Loading computers" testID="computers-loading">
      {SHAPES.map(({ heading, rows }) => (
        <View key={heading}>
          <View style={styles.heading}>
            <View style={{ width: heading }}>
              <Skeleton className="h-3.5 w-full rounded-full" />
            </View>
          </View>
          <Card pad="none" radius="list">
            {rows.map((width) => (
              <View key={width} style={styles.row}>
                <View style={{ width }}>
                  <Skeleton className="h-3.5 w-full rounded-full" />
                </View>
              </View>
            ))}
          </Card>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  note: { gap: 14, paddingTop: 4 },
  heading: { paddingHorizontal: 4, paddingTop: 27, paddingBottom: 11 },
  row: { height: 52, justifyContent: "center", paddingHorizontal: 16 },
});
