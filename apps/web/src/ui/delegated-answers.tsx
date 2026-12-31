import {
  delegatedAnswerLine,
  type CorrectAnswer,
  type DelegatedAnswersView,
  type DelegatedAnswerView,
} from "@sigo/bots/contract";
import { useState } from "react";

import {
  CardActions,
  CardButton,
  CardNote,
  CardProblem,
  CardSmallButton,
} from "./decision-card-parts.tsx";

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
    <section
      aria-label={`Answers of ${botName}`}
      data-slot="delegated-answers"
      className="flex w-full max-w-170 flex-col gap-1"
    >
      {earlier > 0 && (
        <CardSmallButton aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all
            ? "Hide earlier answers"
            : `${earlier} earlier ${earlier === 1 ? "answer" : "answers"}`}
        </CardSmallButton>
      )}
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {(all ? answers : answers.slice(-1)).map((answer) => (
          <DelegatedAnswer
            key={answer.requestId}
            answer={answer}
            botName={botName}
            onCorrect={onCorrect}
          />
        ))}
      </ul>
    </section>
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
  const { asked, canCorrect, correction, delivery, reason, requestId } = answer;
  const { result, note } = delegatedAnswerLine(answer, botName);
  const sending = delivery.state === "sending";
  const typing = words !== undefined && canCorrect;

  function send() {
    const text = words?.trim();
    if (text && !sending) onCorrect({ kind: "correct", requestId, text });
  }

  return (
    <li className="flex min-h-8 flex-col justify-center">
      <div className="flex items-center gap-2 text-body leading-5 text-fg-subtle">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="wrap-anywhere whitespace-pre-wrap text-fg-muted">
            <span className="font-medium">{result}</span>
            {` \u00b7 ${note}`}
          </span>
          <span className="line-clamp-2 wrap-anywhere">{asked}</span>
          {reason && <span className="wrap-anywhere">{reason}</span>}
          {correction && (
            <span className="wrap-anywhere whitespace-pre-wrap">{correction.text}</span>
          )}
        </span>
        {canCorrect && !typing && (
          <CardSmallButton
            className="self-center"
            aria-label={`Correct the answer to: ${asked}`}
            onClick={() => setWords("")}
          >
            {"Correct\u2026"}
          </CardSmallButton>
        )}
      </div>
      {typing && (
        <>
          <CardNote
            label="What should the agent do instead?"
            value={words}
            readOnly={sending}
            onChange={setWords}
            onSend={send}
            onCancel={() => setWords(undefined)}
          />
          {delivery.state === "not_sent" && <CardProblem>Not sent. {delivery.reason}</CardProblem>}
          <div className="flex py-3">
            <CardActions>
              <CardButton tone="plain" onClick={() => setWords(undefined)}>
                Cancel
              </CardButton>
              <CardButton
                tone="main"
                shortcut="field"
                disabled={sending || !words.trim()}
                onClick={send}
              >
                {sending ? "Sending\u2026" : "Send"}
              </CardButton>
            </CardActions>
          </div>
        </>
      )}
    </li>
  );
}
