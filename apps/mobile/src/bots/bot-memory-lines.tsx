import { memoryLines, type BotDocument, type MemoryReceipt } from "@sigo/bots/contract";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

/** What one turn changed in Memory, where it happened (BotReply board, decision 0277). The words open Memory. */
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

/** Half of `Undo` or `Show`, and the room that a finger needs around it. */
const LABEL = 19;
/** Where the text begins in its button. */
const TEXT_TOP = 14;
const TARGET = { width: 64, height: 48 };

/**
 * The label stands in the line, right after the last word (BotReply board). The button over it is larger than the
 * text, so it lies where the text says that its last line ends.
 */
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
  const [end, setEnd] = useState<{ readonly right: number; readonly middle: number }>();
  return (
    <View testID={testID} className="-my-2 items-start px-[16px]">
      <View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={says}
          accessibilityHint="Opens Memory"
          onPress={onOpen}
          className="min-h-[48px] justify-center py-[14px]"
        >
          <Text
            className="text-body text-fg-muted"
            onTextLayout={({ nativeEvent: { lines } }) => {
              const last = lines.at(-1);
              if (last) setEnd({ right: last.x + last.width, middle: last.y + last.height / 2 });
            }}
          >
            {children}
            {action && (
              <Text className="font-medium text-fg">{`\u00a0\u00a0 ${action.label}`}</Text>
            )}
          </Text>
        </Pressable>
        {action && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={action.name}
            onPress={action.run}
            className="absolute"
            style={{
              ...TARGET,
              ...(end
                ? {
                    left: end.right - LABEL - TARGET.width / 2,
                    top: TEXT_TOP + end.middle - TARGET.height / 2,
                  }
                : { right: 0, bottom: 0 }),
            }}
          />
        )}
      </View>
    </View>
  );
}
