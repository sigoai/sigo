import {
  delegatedAnswerLine,
  type CorrectAnswer,
  type DelegatedAnswersView,
  type DelegatedAnswerView,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Text, View } from "react-native";

import { Button } from "../../primitives/button/Button.tsx";
import { CardActions, CardButton, CardNote, CardProblem } from "./cardParts.tsx";

/**
 * What a Bot answered its agent for the owner, who can correct it (rule A24). The last answer is shown and
 * the earlier ones open.
 */
export function DelegatedAnswers({
  answers: { answers },
  botName,
  onCorrect,
}: {
  readonly answers: DelegatedAnswersView;
  readonly botName: string;
  readonly onCorrect: (answer: CorrectAnswer) => void;
}) {
  const [all, setAll] = useState(false);
  const earlier = answers.length - 1;
  return (
    <View testID="delegated-answers" accessibilityLabel={`Answers of ${botName}`} className="gap-2">
      {earlier > 0 && (
        <Button
          size="small"
          variant="ghost"
          className="self-start"
          onPress={() => setAll((open) => !open)}
        >
          {all
            ? "Hide earlier answers"
            : `${earlier} earlier ${earlier === 1 ? "answer" : "answers"}`}
        </Button>
      )}
      {(all ? answers : answers.slice(-1)).map((answer) => (
        <DelegatedAnswer
          key={answer.requestId}
          answer={answer}
          botName={botName}
          onCorrect={onCorrect}
        />
      ))}
    </View>
  );
}

function DelegatedAnswer({
  answer,
  botName,
  onCorrect,
}: {
  readonly answer: DelegatedAnswerView;
  readonly botName: string;
  readonly onCorrect: (answer: CorrectAnswer) => void;
}) {
  const [words, setWords] = useState<string>();
  const { asked, canCorrect, correction, delivery, requestId } = answer;
  const { result, note } = delegatedAnswerLine(answer, botName);
  const sending = delivery.state === "sending";
  const typing = words !== undefined && canCorrect;

  return (
    <View className="min-h-[48px] justify-center">
      <View className="flex-row items-center gap-3">
        <View className="min-w-0 flex-1">
          <Text className="text-body text-fg-muted">
            <Text className="font-medium">{result}</Text>
            {` \u00b7 ${note}`}
          </Text>
          <Text numberOfLines={2} className="text-body text-fg-muted">
            {asked}
          </Text>
          {correction && <Text className="text-body text-fg-muted">{correction.text}</Text>}
        </View>
        {canCorrect && !typing && (
          <Button
            size="small"
            variant="secondary"
            accessibilityLabel={`Correct the answer to: ${asked}`}
            onPress={() => setWords("")}
          >
            {"Correct\u2026"}
          </Button>
        )}
      </View>
      {typing && (
        <>
          <CardNote
            label="What should the agent do instead?"
            value={words}
            editable={!sending}
            onChange={setWords}
          />
          {delivery.state === "not_sent" && (
            <CardProblem>{`Not sent. ${delivery.reason}`}</CardProblem>
          )}
          <CardActions>
            <CardButton
              tone="primary"
              disabled={sending || !words.trim()}
              onPress={() => onCorrect({ kind: "correct", requestId, text: words.trim() })}
            >
              {sending ? "Sending\u2026" : "Send"}
            </CardButton>
            <CardButton tone="ghost" onPress={() => setWords(undefined)}>
              Cancel
            </CardButton>
          </CardActions>
        </>
      )}
    </View>
  );
}
