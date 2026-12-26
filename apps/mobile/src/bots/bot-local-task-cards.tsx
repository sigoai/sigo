// Results to accept and failed work to answer, below the conversation. SIGO-1328 brings the real review.
import type { LocalTaskDecision, LocalTaskDecisions } from "@sigo/bots/headless";
import { useState } from "react";
import { Text, View } from "react-native";

import { Button, Input } from "../ui/index.ts";
import { DelegatedAnswerRow, GuardrailCard, QuestionCard } from "./bot-agent-request-cards.tsx";

export function BotLocalTaskCards({
  botName,
  tasks: { decisions, answered, failed, retry, decide },
  onNotice,
}: {
  readonly botName: string;
  readonly tasks: LocalTaskDecisions;
  readonly onNotice: (notice: string | null) => void;
}) {
  return (
    <View className="gap-3 pt-3">
      {failed && (
        <View className="items-start gap-2">
          <Text className="text-body text-fg-muted">
            {`Could not read the Tasks of ${botName}.`}
          </Text>
          <Button size="small" variant="secondary" testID="bot-local-tasks-retry" onPress={retry}>
            Try again
          </Button>
        </View>
      )}
      {answered.map((answer) => (
        <DelegatedAnswerRow
          key={answer.key}
          botName={botName}
          answer={answer}
          decide={decide}
          onNotice={onNotice}
        />
      ))}
      {decisions.map((decision) => (
        <View
          key={decision.key}
          testID={`bot-local-task-${decision.key}`}
          className="gap-3 rounded-xl bg-surface-card p-3.5"
        >
          <View className="gap-1">
            <Text className="text-label font-semibold text-fg-muted">{labelOf(decision)}</Text>
            <Text accessibilityRole="header" className="text-body font-semibold text-fg">
              {decision.task.title}
            </Text>
          </View>
          {decision.kind === "question" && (
            <QuestionCard decision={decision} decide={decide} onNotice={onNotice} />
          )}
          {decision.kind === "guardrail" && (
            <GuardrailCard decision={decision} decide={decide} onNotice={onNotice} />
          )}
          {decision.kind === "failure" && (
            <FailureCard
              botName={botName}
              decision={decision}
              decide={decide}
              onNotice={onNotice}
            />
          )}
          {decision.kind === "review" && (
            <>
              <AgentWords text={decision.revision.summary} />
              <Button
                full
                disabled={decide.isPending}
                testID={`bot-local-task-${decision.key}-accept`}
                onPress={() => {
                  onNotice(null);
                  decide.mutate(
                    { action: "accept", decision },
                    {
                      onError: () =>
                        onNotice("Could not accept the result. Check it and try again."),
                    },
                  );
                }}
              >
                {`Accept r${decision.revision.number}`}
              </Button>
            </>
          )}
        </View>
      ))}
    </View>
  );
}

function labelOf(decision: LocalTaskDecision): string {
  switch (decision.kind) {
    case "review":
      return `Result r${decision.revision.number}`;
    case "failure":
      return "Not finished";
    case "question":
      return "Question";
    case "guardrail":
      return "Needs your approval";
  }
}

/** Text from an agent or a tool, shown as it is and never as Markdown. */
function AgentWords({ text }: { readonly text: string }) {
  return (
    <View className="gap-1">
      <Text className="text-label text-fg-subtle">What the agent said</Text>
      <Text selectable className="text-body text-fg">
        {text}
      </Text>
    </View>
  );
}

function FailureCard({
  botName,
  decision,
  decide,
  onNotice,
}: {
  readonly botName: string;
  readonly decision: Extract<LocalTaskDecision, { kind: "failure" }>;
  readonly decide: LocalTaskDecisions["decide"];
  readonly onNotice: (notice: string | null) => void;
}) {
  const [text, setText] = useState("");
  const { attempt } = decision;
  const answer = text.trim();
  return (
    <>
      {attempt.state === "gave_up" ? (
        <AgentWords text={attempt.endingNote ?? "The agent gave no reason."} />
      ) : (
        <Text selectable className="text-body text-fg">
          {attempt.endingNote ?? "The terminal of the agent is gone."}
        </Text>
      )}
      <Input
        value={text}
        onChangeText={setText}
        accessibilityLabel={`What should ${botName} do?`}
        placeholder={`What should ${botName} do?`}
        testID={`bot-local-task-${decision.key}-answer`}
      />
      <Button
        full
        disabled={!answer || decide.isPending}
        testID={`bot-local-task-${decision.key}-send`}
        onPress={() => {
          onNotice(null);
          decide.mutate(
            { action: "tell_bot", decision, text: answer },
            { onError: () => onNotice(`Could not tell ${botName}. Try again.`) },
          );
        }}
      >
        Send
      </Button>
    </>
  );
}
