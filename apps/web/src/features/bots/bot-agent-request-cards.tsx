import type { AgentRequest } from "@sigo/bots/contract";
import {
  useAgentRequestAnswers,
  type DelegatedAnswer,
  type LocalTaskDecision,
  type LocalTaskDecisions,
} from "@sigo/bots/headless";
import { useState, type SubmitEvent } from "react";

import { Button, Input, toast } from "../../ui/index.ts";

// What agents ask while they work for a Bot, and what the Bot answered them. SIGO-1328 brings the real cards.

type Decide = LocalTaskDecisions["decide"];
type DecisionOf<Kind> = Extract<LocalTaskDecision, { kind: Kind }>;

const NOT_SENT = "Could not send the answer. Check the request and try again.";

/** What the agent wants, word for word: text from an agent, never Markdown. */
function RequestText({ request }: { readonly request: AgentRequest }) {
  return (
    <>
      {request.guardrail && (
        <p className="m-0 text-fg-muted">Always asks you first: {request.guardrail}</p>
      )}
      {request.about && (
        <p className="m-0 max-h-60 overflow-auto wrap-anywhere whitespace-pre-wrap">
          {request.about}
        </p>
      )}
      {request.command && (
        <pre
          aria-label="Command"
          className="m-0 max-h-60 overflow-auto rounded-row bg-fill-faint p-2 font-mono text-label wrap-anywhere whitespace-pre-wrap"
        >
          {request.command}
        </pre>
      )}
      {request.files.map((file) => (
        <details key={file.path}>
          <summary className="cursor-pointer wrap-anywhere">
            {file.path} (+{file.added} -{file.removed})
          </summary>
          <pre className="m-0 max-h-60 overflow-auto p-2 font-mono text-label whitespace-pre">
            {file.lines.join("\n")}
          </pre>
        </details>
      ))}
    </>
  );
}

function InTerminal() {
  return (
    <p className="m-0 text-fg-muted">
      Sigo cannot read all of this. Answer it in the terminal of the agent.
    </p>
  );
}

export function QuestionCard({
  decision,
  decide,
}: {
  readonly decision: DecisionOf<"question">;
  readonly decide: Decide;
}) {
  const { request } = decision;
  const { answers, complete, choose, write } = useAgentRequestAnswers(request.questions);
  if (request.questions.length === 0) {
    return (
      <>
        <RequestText request={request} />
        <InTerminal />
      </>
    );
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!complete || decide.isPending) return;
    decide.mutate(
      { action: "answer", decision, answers },
      { onError: () => toast.error(NOT_SENT) },
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <RequestText request={request} />
      {request.questions.map((question, at) => (
        // The order of the questions is fixed, and two can have the same words.
        // oxlint-disable-next-line react/no-array-index-key -- a question has no ID of its own
        <fieldset key={at} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="p-0 wrap-anywhere whitespace-pre-wrap">{question.text}</legend>
          {question.options.map((option, place) => (
            <label key={option.label} className="flex cursor-pointer items-start gap-2">
              <input
                type={question.several ? "checkbox" : "radio"}
                name={`${decision.key}:${at}`}
                checked={answers[at]?.options.includes(place) ?? false}
                onChange={() => choose(at, place)}
              />
              <span className="min-w-0 wrap-anywhere">
                {option.label}
                {option.description && (
                  <span className="block text-label text-fg-muted">{option.description}</span>
                )}
              </span>
            </label>
          ))}
          {question.ownWords && (
            <Input
              value={answers[at]?.text ?? ""}
              onChange={(event) => write(at, event.target.value)}
              aria-label={`Your own answer: ${question.text}`}
              placeholder="Or answer in your own words"
            />
          )}
        </fieldset>
      ))}
      <div className="flex justify-end">
        <Button type="submit" size="small" disabled={!complete || decide.isPending}>
          Send
        </Button>
      </div>
    </form>
  );
}

export function GuardrailCard({
  decision,
  decide,
}: {
  readonly decision: DecisionOf<"guardrail">;
  readonly decide: Decide;
}) {
  const { request } = decision;
  const act = (action: "approve" | "decline") => () =>
    decide.mutate({ action, decision }, { onError: () => toast.error(NOT_SENT) });
  return (
    <>
      <RequestText request={request} />
      {request.canApprove ? (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={decide.isPending}
            onClick={act("decline")}
          >
            Decline
          </Button>
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={decide.isPending}
            onClick={act("approve")}
          >
            Allow once
          </Button>
        </div>
      ) : (
        <InTerminal />
      )}
    </>
  );
}

/** Every answer the Bot gave on the Tasks that go on. */
export function DelegatedAnswers({
  botName,
  tasks: { answered, decide },
}: {
  readonly botName: string;
  readonly tasks: LocalTaskDecisions;
}) {
  if (answered.length === 0) return null;
  return (
    <section
      aria-label={`Answered by ${botName}`}
      className="box-border flex w-full max-w-160 flex-col gap-2 p-3.5 text-body text-fg"
    >
      <h3 className="m-0 text-label font-semibold text-fg-muted">Answered by {botName}</h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {answered.map((answer) => (
          <AnswerRow key={answer.key} botName={botName} answer={answer} decide={decide} />
        ))}
      </ul>
    </section>
  );
}

function AnswerRow({
  botName,
  answer,
  decide,
}: {
  readonly botName: string;
  readonly answer: DelegatedAnswer;
  readonly decide: Decide;
}) {
  const [text, setText] = useState<string>();
  const { request, task } = answer;
  const asked = request.command || request.questions[0]?.text || request.about;

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const correction = text?.trim();
    if (!correction || decide.isPending) return;
    decide.mutate(
      { action: "correct", decision: answer, text: correction },
      {
        onSuccess: () => setText(undefined),
        onError: () => toast.error("Could not send the correction. Try again."),
      },
    );
  }

  return (
    <li className="flex min-w-0 flex-col gap-1 wrap-anywhere">
      <span className="text-label text-fg-subtle">{task.title}</span>
      <span className="max-h-40 overflow-auto whitespace-pre-wrap">{asked}</span>
      <span>
        {botName}: {request.answer}
      </span>
      {request.correction && (
        <span className="text-fg-muted">
          You corrected it: {request.correction}
          {request.correctionWaiting && " (the agent does not have it yet)"}
        </span>
      )}
      {text !== undefined ? (
        <form onSubmit={submit} className="flex items-center gap-2">
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            aria-label="What should the agent do instead?"
            placeholder="What should the agent do instead?"
            className="min-w-0 flex-1"
          />
          <Button type="submit" size="small" disabled={!text.trim() || decide.isPending}>
            Send
          </Button>
        </form>
      ) : (
        answer.canCorrect && (
          <div>
            <Button type="button" size="small" variant="secondary" onClick={() => setText("")}>
              Correct
            </Button>
          </div>
        )
      )}
    </li>
  );
}
