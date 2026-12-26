// Mobile "Handle one by one" Queue Mode screen (board IOSQueue; Decision 0053 & 0057).
// Terminals that need you, one after another. Skip leaves one for later.
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { backItem, type PageHeader } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Icon } from "../ui/index.ts";
import { QueueTerminalItem, buildMobileQueueItems } from "./mobile-queue-items.tsx";

export function MobileQueueScreen({
  visible,
  service,
  terminalEntries,
  onClose,
  onOpenTerminal,
}: {
  readonly visible: boolean;
  readonly service: URL;
  readonly terminalEntries: readonly InboxEntry[];
  readonly onClose: () => void;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
}) {
  const colors = useThemeColors();
  const [handledIds, setHandledIds] = useState<ReadonlySet<string>>(() => new Set());
  const [skippedIds, setSkippedIds] = useState<readonly string[]>([]);

  if (!visible) return null;

  const allItems = buildMobileQueueItems(terminalEntries);
  const remaining = allItems.filter((item) => !handledIds.has(item.id));
  const orderedRemaining = [
    ...remaining.filter((item) => !skippedIds.includes(item.id)),
    ...remaining.filter((item) => skippedIds.includes(item.id)),
  ];
  const current = orderedRemaining[0];
  const isDone = current === undefined;
  const totalCount = handledIds.size + orderedRemaining.length;
  const handledCount = handledIds.size;

  function markHandled(id: string) {
    setHandledIds((prev) => new Set([...prev, id]));
  }

  function skipCurrent() {
    if (!current || orderedRemaining.length <= 1) return;
    setSkippedIds((prev) => [...prev.filter((id) => id !== current.id), current.id]);
  }

  function openTerminal(reference: TerminalReference, title: string) {
    onClose();
    onOpenTerminal(reference, title);
  }

  const progress =
    totalCount > 0 ? (
      <View
        testID="queue-progress"
        accessibilityRole="progressbar"
        accessibilityLabel="Triage progress"
        className="flex-row items-center gap-1"
      >
        {[...Array(totalCount).keys()].map((slot) => (
          <View
            key={slot}
            style={[
              styles.dot,
              {
                width: slot === handledCount && !isDone ? 18 : 6,
                backgroundColor:
                  isDone || slot < handledCount
                    ? colors.statusDone
                    : slot === handledCount
                      ? colors.statusAttention
                      : colors.fillStrong,
              },
            ]}
          />
        ))}
      </View>
    ) : null;

  // Native pinned bar (IOSQueue, design decision 0126): the queue stays a full-screen Modal (orchestrator
  // decision 2) hosting a single-item native stack, so `Exit one by one` becomes the leading `‹ Inbox` back item.
  const header: PageHeader = {
    title: "One by one",
    left: [backItem({ title: "Inbox", onPress: onClose })],
    ...(!isDone &&
      orderedRemaining.length > 1 && {
        right: [
          {
            kind: "button",
            title: "Skip",
            accessibilityLabel: "Skip",
            testID: "queue-skip-button",
            onPress: skipCurrent,
          },
        ],
      }),
    titleView: (
      <View className="items-center gap-1">
        <Text accessibilityRole="header" className="text-body font-semibold text-fg">
          One by one
        </Text>
        {progress}
      </View>
    ),
  };

  return (
    <ScreenModal
      screenId="mobile-queue-modal"
      presentation="fullScreenModal"
      gestureEnabled={false}
      onDismiss={onClose}
    >
      <PageStack header={header}>
        <View className="flex-1 bg-surface-grouped" testID="mobile-queue-screen">
          {isDone ? (
            <View
              testID="queue-done-panel"
              className="flex-1 items-center justify-center gap-3 px-6"
            >
              <View className="h-14 w-14 items-center justify-center rounded-full bg-status-done-dim">
                <Icon accessible={false} name="checkmark" size={26} color={colors.statusDone} />
              </View>
              <Text className="text-title-lg font-semibold text-fg">All done</Text>
              <Text className="text-center text-body text-fg-muted">
                {`Replied to ${handledCount} ${handledCount === 1 ? "request" : "requests"}; agents have resumed.`}
              </Text>
              <View className="mt-2">
                <Button variant="primary" testID="queue-back-inbox" onPress={onClose}>
                  Back to Inbox
                </Button>
              </View>
            </View>
          ) : (
            <ScrollView
              contentInsetAdjustmentBehavior="automatic"
              contentContainerClassName="gap-3 p-4 pb-10"
            >
              <QueueTerminalItem
                key={current.id}
                service={service}
                entry={current.entry}
                onAnswered={() => markHandled(current.id)}
                onOpenTerminal={() => openTerminal(current.entry.reference, current.entry.title)}
              />

              {orderedRemaining.length > 1 && (
                <Text className="pt-2 text-center text-caption text-fg-subtle">
                  Advances to the next after reply · Skip leaves this one for later
                </Text>
              )}
            </ScrollView>
          )}
        </View>
      </PageStack>
    </ScreenModal>
  );
}

const styles = StyleSheet.create({
  dot: {
    height: 6,
    borderRadius: 3,
  },
});
