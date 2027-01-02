// The Local Tasks of a Bot in the text of its conversation (decision 0225): what was settled, and one row for each Task
// that goes on. What waits for the owner stands in the card at the bottom instead (decision 0279).
import type { LocalTaskRow } from "@sigo/bots/contract";
import type {
  LivePreviewTarget,
  LocalTaskCard as LocalTaskCardModel,
  ReviewChangesRef,
} from "@sigo/bots/headless";
import { Text, View } from "react-native";

import { LocalTaskRows, Button } from "../ui/index.ts";
import { LocalTaskCard } from "./local-task-card.tsx";
import type { BotLocalTasks } from "./use-bot-local-tasks.ts";

/** What was settled takes no answer. */
const NO_ANSWER = () => undefined;

export function previewOf(
  card: LocalTaskCardModel,
  open: (target: LivePreviewTarget) => void,
): (() => void) | undefined {
  const preview = card.kind === "review" ? card.preview : undefined;
  return preview && (() => open(preview));
}

export function BotLocalTaskCards({
  botName,
  settled,
  rows,
  tasks: { failed, retry },
  onOpenTask,
  onOpenChanges,
  onOpenPreview,
  onOpenOutside,
}: {
  readonly botName: string;
  /** Without what the Bot answered for its owner: that is on the page of the Task. */
  readonly settled: readonly LocalTaskCardModel[];
  readonly rows: readonly LocalTaskRow[];
  readonly tasks: Pick<BotLocalTasks, "failed" | "retry">;
  readonly onOpenTask: (taskId: string) => void;
  readonly onOpenChanges: (changes: ReviewChangesRef) => void;
  readonly onOpenPreview: (target: LivePreviewTarget) => void;
  readonly onOpenOutside: (id: string) => void;
}) {
  return (
    <View className="gap-[20px] pt-[20px]">
      {failed && (
        <View className="items-start gap-2 px-[16px]">
          <Text className="text-body text-fg-muted">
            {`Could not read the Tasks of ${botName}.`}
          </Text>
          <Button size="small" variant="secondary" testID="bot-local-tasks-retry" onPress={retry}>
            Try again
          </Button>
        </View>
      )}
      {settled.map((card) => (
        <View key={card.key} testID={`bot-local-task-${card.key}`}>
          <LocalTaskCard
            card={card}
            botName={botName}
            place={{ kind: "chat" }}
            onAnswer={NO_ANSWER}
            onOpenOutside={onOpenOutside}
            onOpenChanges={onOpenChanges}
            onOpenPreview={previewOf(card, onOpenPreview)}
          />
        </View>
      ))}
      {rows.length > 0 && <LocalTaskRows tasks={rows} onOpen={onOpenTask} />}
    </View>
  );
}
