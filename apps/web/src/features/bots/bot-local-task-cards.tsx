import type { LocalTaskDecision, LocalTaskDecisions } from "@sigo/bots/headless";
import { useState, type SubmitEvent } from "react";

import { Button, Input, toast } from "../../ui/index.ts";
import { DelegatedAnswers, GuardrailCard, QuestionCard } from "./bot-agent-request-cards.tsx";
import { BotAttemptWaits } from "./bot-attempt-waits.tsx";
import { BotDeliveryEvidence } from "./bot-delivery-evidence.tsx";

/** Results to accept and failed work to answer, below the conversation. SIGO-1328 brings the real review. */
export function BotLocalTaskCards({
  botName,
  tasks,
}: {
  readonly botName: string;
  readonly tasks: LocalTaskDecisions;
}) {
  const { decisions, failed, retry, change, decide } = tasks;
  return (
    <>
      <DelegatedAnswers botName={botName} tasks={tasks} />
      <BotAttemptWaits waits={tasks.waits} />
      {failed && (
        <p role="alert" className="m-0 flex items-center gap-2 text-body text-fg-muted">
          Could not read the Tasks of {botName}.
          <Button type="button" size="small" variant="secondary" onClick={retry}>
            Try again
          </Button>
        </p>
      )}
      {decisions.map((decision) => (
        <section
          key={decision.key}
          data-slot="bot-local-task-card"
          aria-label={`${labelOf(decision)}: ${decision.task.title}`}
          className="box-border flex w-full max-w-160 flex-col gap-3 rounded-card bg-surface-card p-3.5 text-body text-fg ring-1 ring-line-hair"
        >
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="flex-none text-label font-semibold text-fg-muted">
              {labelOf(decision)}
            </span>
            <h3 className="m-0 min-w-0 text-body font-semibold wrap-anywhere">
              {decision.task.title}
            </h3>
          </div>
          {decision.kind === "question" && <QuestionCard decision={decision} decide={decide} />}
          {decision.kind === "guardrail" && <GuardrailCard decision={decision} decide={decide} />}
          {decision.kind === "failure" && (
            <FailureCard botName={botName} decision={decision} decide={decide} />
          )}
          {decision.kind === "review" && (
            <ReviewCard botName={botName} decision={decision} change={change} decide={decide} />
          )}
        </section>
      ))}
    </>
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
    <div className="flex flex-col gap-1">
      <span className="text-label text-fg-subtle">What the agent said</span>
      <p className="m-0 max-h-60 overflow-auto wrap-anywhere whitespace-pre-wrap">{text}</p>
    </div>
  );
}

function ReviewCard({
  botName,
  decision,
  change,
  decide,
}: {
  readonly botName: string;
  readonly decision: Extract<LocalTaskDecision, { kind: "review" }>;
  readonly change: LocalTaskDecisions["change"];
  readonly decide: LocalTaskDecisions["decide"];
}) {
  const [text, setText] = useState("");
  const { evidence, revision, task } = decision;
  const feedback = text.trim();

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!feedback || decide.isPending) return;
    decide.mutate(
      { action: "request_changes", decision, feedback },
      { onError: () => toast.error("Could not ask for changes. Check the result and try again.") },
    );
  }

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
      <form onSubmit={submit} className="flex items-center gap-2">
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label="What should change?"
          placeholder="What should change?"
          className="min-w-0 flex-1"
        />
        <Button
          type="submit"
          size="small"
          variant="secondary"
          disabled={!feedback || decide.isPending}
        >
          Request changes
        </Button>
        <Button
          type="button"
          size="small"
          variant="primary"
          disabled={decide.isPending}
          onClick={() =>
            decide.mutate(
              { action: "accept", decision },
              {
                onError: () => toast.error("Could not accept the result. Check it and try again."),
              },
            )
          }
        >
          Accept r{revision.number}
        </Button>
      </form>
    </>
  );
}

function FailureCard({
  botName,
  decision,
  decide,
}: {
  readonly botName: string;
  readonly decision: Extract<LocalTaskDecision, { kind: "failure" }>;
  readonly decide: LocalTaskDecisions["decide"];
}) {
  const [text, setText] = useState("");
  const { attempt } = decision;

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const answer = text.trim();
    if (!answer || decide.isPending) return;
    decide.mutate(
      { action: "tell_bot", decision, text: answer },
      { onError: () => toast.error(`Could not tell ${botName}. Try again.`) },
    );
  }

  return (
    <>
      {attempt.state === "gave_up" ? (
        <AgentWords text={attempt.endingNote ?? "The agent gave no reason."} />
      ) : (
        <p className="m-0 wrap-anywhere whitespace-pre-wrap">
          {attempt.endingNote ?? "The terminal of the agent is gone."}
        </p>
      )}
      <form onSubmit={submit} className="flex items-center gap-2">
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label={`What should ${botName} do?`}
          placeholder={`What should ${botName} do?`}
          className="min-w-0 flex-1"
        />
        <Button type="submit" size="small" disabled={!text.trim() || decide.isPending}>
          Send
        </Button>
      </form>
    </>
  );
}
