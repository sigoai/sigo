// What agents ask while they work for a Bot, and what the Bot answered them. SIGO-1328 brings the real cards.
import type { AgentRequest } from "@sigo/bots/contract";
import {
  useAgentRequestAnswers,
  type DelegatedAnswer,
  type LocalTaskDecision,
  type LocalTaskDecisions,
} from "@sigo/bots/headless";
import { useState } from "react";
import { Text, View } from "react-native";

import { Button, Input } from "../ui/index.ts";

type DecisionOf<Kind> = Extract<LocalTaskDecision, { kind: Kind }>;

interface CardProps<Kind> {
  readonly decision: DecisionOf<Kind>;
  readonly decide: LocalTaskDecisions["decide"];
  readonly onNotice: (notice: string | null) => void;
}

const NOT_SENT = "Could not send the answer. Check the request and try again.";

/** What the agent wants, word for word: text from an agent, never Markdown. */
function RequestText({ request }: { readonly request: AgentRequest }) {
  const parts = [
    request.guardrail && `Always asks you first: ${request.guardrail}`,
    request.about,
    request.command,
    ...request.files.map((file) =>
      [`${file.path} (+${file.added} -${file.removed})`, ...file.lines].join("\n"),
    ),
  ].filter(Boolean);
  return parts.map((part) => (
    <Text key={part} selectable className="text-body text-fg">
      {part}
    </Text>
  ));
}

function InTerminal() {
  return (
    <Text className="text-body text-fg-muted">
      Sigo cannot read all of this. Answer it in the terminal of the agent.
    </Text>
  );
}

export function QuestionCard({ decision, decide, onNotice }: CardProps<"question">) {
  const { request, key } = decision;
  const { answers, complete, choose, write } = useAgentRequestAnswers(request.questions);
  return (
    <>
      <RequestText request={request} />
      {request.questions.length === 0 && <InTerminal />}
      {request.questions.map((question, at) => (
        // oxlint-disable-next-line react/no-array-index-key -- a question has no ID of its own
        <View key={at} className="gap-2">
          <Text selectable className="text-body text-fg">
            {question.text}
          </Text>
          {question.options.map((option, place) => {
            const chosen = answers[at]?.options.includes(place) ?? false;
            return (
              <Button
                key={option.label}
                full
                variant="secondary"
                testID={`bot-local-task-${key}-${at}-${place}`}
                onPress={() => choose(at, place)}
              >
                {`${chosen ? "Chosen: " : ""}${option.label}${option.description && `\n${option.description}`}`}
              </Button>
            );
          })}
          {question.ownWords && (
            <Input
              value={answers[at]?.text ?? ""}
              onChangeText={(text) => write(at, text)}
              accessibilityLabel={`Your own answer: ${question.text}`}
              placeholder="Or answer in your own words"
              testID={`bot-local-task-${key}-${at}-words`}
            />
          )}
        </View>
      ))}
      {request.questions.length > 0 && (
        <Button
          full
          disabled={!complete || decide.isPending}
          testID={`bot-local-task-${key}-send`}
          onPress={() => {
            onNotice(null);
            decide.mutate(
              { action: "answer", decision, answers },
              { onError: () => onNotice(NOT_SENT) },
            );
          }}
        >
          Send
        </Button>
      )}
    </>
  );
}

export function GuardrailCard({ decision, decide, onNotice }: CardProps<"guardrail">) {
  const { request, key } = decision;
  const act = (action: "approve" | "decline") => () => {
    onNotice(null);
    decide.mutate({ action, decision }, { onError: () => onNotice(NOT_SENT) });
  };
  return (
    <>
      <RequestText request={request} />
      {request.canApprove ? (
        <>
          <Button
            full
            variant="secondary"
            disabled={decide.isPending}
            testID={`bot-local-task-${key}-decline`}
            onPress={act("decline")}
          >
            Decline
          </Button>
          <Button
            full
            variant="secondary"
            disabled={decide.isPending}
            testID={`bot-local-task-${key}-approve`}
            onPress={act("approve")}
          >
            Allow once
          </Button>
        </>
      ) : (
        <InTerminal />
      )}
    </>
  );
}

/** One answer the Bot gave on a Task that goes on. */
export function DelegatedAnswerRow({
  botName,
  answer,
  decide,
  onNotice,
}: {
  readonly botName: string;
  readonly answer: DelegatedAnswer;
  readonly decide: LocalTaskDecisions["decide"];
  readonly onNotice: (notice: string | null) => void;
}) {
  const [text, setText] = useState<string>();
  const { request, task, key } = answer;
  const correction = text?.trim() ?? "";
  return (
    <View testID={`bot-answered-${key}`} className="gap-1 px-3.5">
      <Text className="text-label text-fg-subtle">{task.title}</Text>
      <Text selectable className="text-body text-fg">
        {request.command || request.questions[0]?.text || request.about}
      </Text>
      <Text selectable className="text-body text-fg">
        {`${botName}: ${request.answer}`}
      </Text>
      {request.correction !== "" && (
        <Text selectable className="text-body text-fg-muted">
          {`You corrected it: ${request.correction}${request.correctionWaiting ? " (the agent does not have it yet)" : ""}`}
        </Text>
      )}
      {text === undefined && answer.canCorrect && (
        <Button
          size="small"
          variant="secondary"
          testID={`bot-answered-${key}-correct`}
          onPress={() => setText("")}
        >
          Correct
        </Button>
      )}
      {text !== undefined && (
        <>
          <Input
            value={text}
            onChangeText={setText}
            accessibilityLabel="What should the agent do instead?"
            placeholder="What should the agent do instead?"
            testID={`bot-answered-${key}-text`}
          />
          <Button
            full
            disabled={!correction || decide.isPending}
            testID={`bot-answered-${key}-send`}
            onPress={() => {
              onNotice(null);
              decide.mutate(
                { action: "correct", decision: answer, text: correction },
                {
                  onSuccess: () => setText(undefined),
                  onError: () => onNotice("Could not send the correction. Try again."),
                },
              );
            }}
          >
            Send
          </Button>
        </>
      )}
    </View>
  );
}
