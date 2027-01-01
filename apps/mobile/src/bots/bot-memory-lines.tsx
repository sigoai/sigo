import { memoryLines, type BotDocument, type MemoryReceipt } from "@sigo/bots/contract";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

/** What one turn changed in Memory, where it happened (BotReply board, decision 0272). The words open Memory. */
export function BotMemoryLines({
  receipts,
  documents,
  onOpen,
  onUndo,
}: {
  readonly receipts: readonly MemoryReceipt[];
  readonly documents: readonly BotDocument[];
  readonly onOpen: () => void;
  /** Undefined while its computer is away. */
  readonly onUndo: ((receipt: MemoryReceipt) => void) | undefined;
}) {
  const told = memoryLines(receipts, documents);
  if (told.kind === "many")
    return (
      <MemoryLine
        testID="bot-memory-changes"
        says={told.text}
        onOpen={onOpen}
        action={{ label: "Show", name: "Show Memory", run: onOpen }}
      >
        {told.text}
      </MemoryLine>
    );
  return told.lines.map(({ receipt, lead, old, words, undoable }) => (
    <MemoryLine
      key={receipt.id}
      testID="bot-memory-change"
      says={old ? `${lead} ${old}, now ${words}` : `${lead} ${words}`}
      onOpen={onOpen}
      action={
        undoable && onUndo
          ? { label: "Undo", name: `Undo: ${words}`, run: () => onUndo(receipt) }
          : undefined
      }
    >
      {lead} {old && <Text className="line-through">{old}</Text>}
      {old && " "}
      {words}
    </MemoryLine>
  ));
}

/** The button stands beside the words and not inside of them, so that it can be as large as a finger needs. */
function MemoryLine({
  testID,
  says,
  onOpen,
  action,
  children,
}: {
  readonly testID: string;
  /** The line for a screen reader, which cannot tell words that are struck through. */
  readonly says: string;
  readonly onOpen: () => void;
  readonly action?:
    | { readonly label: string; readonly name: string; readonly run: () => void }
    | undefined;
  readonly children: ReactNode;
}) {
  return (
    <View testID={testID} className="-my-2 flex-row items-end gap-1 px-[16px]">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={says}
        accessibilityHint="Opens Memory"
        onPress={onOpen}
        className="min-h-[48px] shrink justify-center py-[14px]"
      >
        <Text className="text-body text-fg-muted">{children}</Text>
      </Pressable>
      {action && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.name}
          onPress={action.run}
          className="min-h-[48px] min-w-[48px] items-center justify-center px-2"
        >
          <Text className="text-body font-medium text-fg">{action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}
