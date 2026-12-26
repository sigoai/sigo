// Results to accept and failed work to answer, below the conversation. SIGO-1328 brings the real review.
import type { LocalTaskDecision, LocalTaskDecisions } from "@sigo/bots/headless";
import { useState } from "react";
import { Text, View } from "react-native";

import { Button, Input } from "../ui/index.ts";
import { DelegatedAnswerRow, GuardrailCard, QuestionCard } from "./bot-agent-request-cards.tsx";
import { BotAttemptWaits } from "./bot-attempt-waits.tsx";
import { BotDeliveryEvidence } from "./bot-delivery-evidence.tsx";

export function BotLocalTaskCards({
  botName,
  tasks: { decisions, answered, waits, failed, retry, change, decide },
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
      <BotAttemptWaits waits={waits} />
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
          {decision.kind === "review" && (
            <ReviewCard
              botName={botName}
              decision={decision}
              change={change}
              decide={decide}
              onNotice={onNotice}
            />
          )}
          {decision.kind === "failure" && (
            <FailureCard
              botName={botName}
              decision={decision}
              decide={decide}
              onNotice={onNotice}
            />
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

function ReviewCard({
  botName,
  decision,
  change,
  decide,
  onNotice,
}: {
  readonly botName: string;
  readonly decision: Extract<LocalTaskDecision, { kind: "review" }>;
  readonly change: LocalTaskDecisions["change"];
  readonly decide: LocalTaskDecisions["decide"];
  readonly onNotice: (notice: string | null) => void;
}) {
  const [text, setText] = useState("");
  const { evidence, revision, task } = decision;
  const feedback = text.trim();
  return (
    <>
      <AgentWords text={revision.summary} />
      {evidence && (
        <BotDeliveryEvidence
          botName={botName}
          evidence={evidence}
          change={(path) => change({ taskId: task.id, attemptId: revision.attemptId, path })}
        />
      )}
      <Input
        value={text}
        onChangeText={setText}
        accessibilityLabel="What should change?"
        placeholder="What should change?"
        testID={`bot-local-task-${decision.key}-feedback`}
      />
      <Button
        full
        variant="secondary"
        disabled={!feedback || decide.isPending}
        testID={`bot-local-task-${decision.key}-request-changes`}
        onPress={() => {
          onNotice(null);
          decide.mutate(
            { action: "request_changes", decision, feedback },
            {
              onError: () => onNotice("Could not ask for changes. Check the result and try again."),
            },
          );
        }}
      >
        Request changes
      </Button>
      <Button
        full
        disabled={decide.isPending}
        testID={`bot-local-task-${decision.key}-accept`}
        onPress={() => {
          onNotice(null);
          decide.mutate(
            { action: "accept", decision },
            { onError: () => onNotice("Could not accept the result. Check it and try again.") },
          );
        }}
      >
        {`Accept r${revision.number}`}
      </Button>
    </>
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
