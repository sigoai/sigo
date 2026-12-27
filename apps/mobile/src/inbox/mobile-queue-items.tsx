// Items of the "Handle one by one" Queue (board IOSQueue; Decision 0053 & 0057): the terminals that need you, and the
// card shown for the current one. `MobileQueueScreen` owns the queue progress. Local Tasks have their own deck on Home.
import type { InboxEntry } from "@sigo/terminals/contract";
import { Text, View } from "react-native";

import { InitialTile, initialTileTone } from "../ui/index.ts";
import { tileLetter, tileName } from "./inbox-view.ts";
import { WaitingAnswer, useWaitingChat } from "./waiting-answer.tsx";

export interface MobileQueueItem {
  readonly id: string;
  readonly entry: InboxEntry;
}

export function buildMobileQueueItems(entries: readonly InboxEntry[]): readonly MobileQueueItem[] {
  return entries
    .filter((entry) => entry.group === "attention" && !entry.mark.muted)
    .map((entry) => {
      const { environmentId, coreId, terminalId } = entry.reference;
      return { id: `${environmentId}:${coreId}:${terminalId}`, entry };
    });
}

/** Current terminal Needs you entry: its tile, title, agent, and the question with its answers. */
export function QueueTerminalItem({
  service,
  entry,
  onAnswered,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly entry: InboxEntry;
  readonly onAnswered: () => void;
  readonly onOpenTerminal: () => void;
}) {
  const waiting = useWaitingChat(service, entry.reference, true, onAnswered);
  return (
    <View
      testID={`queue-terminal-item-${entry.reference.terminalId}`}
      className="overflow-hidden rounded-card border border-line-hair bg-surface-card pb-2 pt-4"
    >
      <View className="flex-row items-center gap-2.5 px-[18px]">
        <InitialTile letter={tileLetter(entry)} tone={initialTileTone(tileName(entry))} />
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="text-title font-semibold text-fg">
            {entry.title}
          </Text>
          <Text numberOfLines={1} className="text-caption text-fg-subtle">
            {entry.agent ?? "terminal"}
          </Text>
        </View>
      </View>
      {!waiting.request && (
        <Text className="px-[18px] pt-3 text-title text-fg">
          {entry.permission?.question ?? entry.message ?? "Waiting for your reply"}
        </Text>
      )}
      <WaitingAnswer waiting={waiting} onOpen={onOpenTerminal} testID="queue-terminal-answer" />
    </View>
  );
}
