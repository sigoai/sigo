import {
  formatApprovalCut,
  newBotStartLabel,
  reviewFields,
  type NewBotDecisionAnswer,
  type NewBotDecisionPayload,
} from "@sigo/bots/contract";
import {
  CODING_PLAN_SETUP,
  autoPickedCodingPlan,
  type CodingPlanReadiness,
} from "@sigo/model-access/contract";
import { formatRoutineTrigger } from "@sigo/routines/headless";
import { ChevronsUpDown } from "lucide-react";
import { useState, type ReactNode } from "react";

import { AgentMark } from "./agent-mark.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { ConnectorMark } from "./connector-mark.tsx";
import { isCardShortcut } from "./decision-card-marks.tsx";
import {
  CardActions,
  CardButton,
  CardFooter,
  CardProblem,
  CardSmallButton,
  DecisionCardSurface,
} from "./decision-card-parts.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";

export interface BotProposalCardProps {
  readonly place?: "bottom" | "chat";
  readonly proposal: NewBotDecisionPayload;
  readonly botName: string;
  readonly computer: string;
  readonly plans: readonly CodingPlanReadiness[];
  readonly checking?: boolean;
  readonly pending: boolean;
  readonly offline: boolean;
  readonly problem?: string | undefined;
  readonly onAnswer: (answer: NewBotDecisionAnswer) => void;
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-h-7.5 items-center gap-3">
      <dt className="w-20 flex-none text-fg-muted">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-1 items-center gap-2 wrap-anywhere">{children}</dd>
    </div>
  );
}

/** One approval for the full job and everything it may use (decision 0241). */
export function BotProposalCard({
  place = "bottom",
  proposal,
  botName,
  computer,
  plans,
  checking = false,
  pending,
  offline,
  problem,
  onAnswer,
}: BotProposalCardProps) {
  const [expanded, setExpanded] = useState(false);
  const { title, avatar, name, summary, start, uses, skills, responsibility, outsideText } =
    proposal;
  const review = reviewFields([{ label: "Its job", value: responsibility }], expanded);
  const job = review.fields[0];
  const [choice, setChoice] = useState<string>();
  const ready = plans.filter((plan) => plan.readiness.state === "ready");
  const wanted = choice ?? proposal.modelId;
  const selected = wanted
    ? ready.find((plan) => plan.codingPlan === wanted)
    : autoPickedCodingPlan(ready);
  const modelId = wanted ?? selected?.codingPlan;
  const unavailable =
    Object.entries(CODING_PLAN_SETUP).find(([id]) => id === wanted)?.[1].displayName ?? wanted;
  const modelName =
    selected?.displayName ?? (unavailable ? `${unavailable} unavailable` : "None is ready");
  const off = offline || pending;
  const canCreate = !off && !checking && review.state === "ready";
  function create() {
    if (canCreate)
      onAnswer({
        decision: "create",
        ...(expanded && { fullTextOpened: true }),
        ...(modelId && { modelId }),
      });
  }
  return (
    <DecisionCardSurface
      place={place}
      tabIndex={0}
      aria-label={title}
      data-slot="bot-decision-card"
      data-kind="new_bot"
      data-state="open"
      onKeyDown={(event) => {
        if (isCardShortcut(event)) {
          event.preventDefault();
          create();
        }
      }}
    >
      <div className="flex items-center gap-3">
        <BotAvatar {...avatar} className="size-9 flex-none" />
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-body-xl leading-5.5 font-semibold text-pretty wrap-anywhere">
            {title}
          </h3>
          <p className="m-0 text-pretty wrap-anywhere text-fg-muted">{summary}</p>
        </div>
      </div>
      <dl className="m-0 mt-3">
        <Row label="Starts">{newBotStartLabel(start, formatRoutineTrigger)}</Row>
        {uses.map(({ connectorId, connectionId, service, account, level, signIn }, index) => (
          <Row key={connectionId ?? connectorId} label={index === 0 ? "Uses" : ""}>
            <ConnectorMark mark={connectorId} />
            <span>
              {service}
              {account && (
                <>
                  {" "}
                  <bdi>{account}</bdi>
                </>
              )}{" "}
              <span className="text-fg-muted">
                {level === "read" ? "Read only" : "Read and write"}
                {signIn && " \u00b7 Sign in after creating"}
              </span>
            </span>
          </Row>
        ))}
        {skills.length > 0 && (
          <Row label="Skills">{skills.map((skill) => skill.name).join(", ")}</Row>
        )}
        <Row label="Model">
          {checking ? (
            <span>Checking models…</span>
          ) : ready.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Model: ${modelName}`}
                  disabled={off}
                  className="-mx-2 flex min-h-7 items-center gap-2 rounded-row border-0 bg-transparent px-2 text-body text-fg hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus disabled:text-fg-disabled data-[state=open]:bg-fill-regular"
                >
                  <AgentMark agent={modelId ?? ""} aria-hidden="true" />
                  {modelName}
                  <ChevronsUpDown aria-hidden="true" className="size-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-65">
                <DropdownMenuRadioGroup value={modelId ?? ""} onValueChange={setChoice}>
                  {ready.map((plan) => (
                    <DropdownMenuRadioItem key={plan.codingPlan} value={plan.codingPlan}>
                      <AgentMark agent={plan.codingPlan} aria-hidden="true" />
                      {plan.displayName}
                      <span className="ml-auto text-fg-muted">Your plan</span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span>
              {modelName} <span className="text-fg-muted">{name} starts when it has one</span>
            </span>
          )}
        </Row>
        <Row label="Computer">{computer}</Row>
      </dl>
      <h4 className="m-0 mt-3 mb-0.5 text-body font-normal text-fg-muted">Its job</h4>
      <p className="m-0 max-w-[68ch] text-body-lg leading-5.25 text-pretty wrap-anywhere whitespace-pre-wrap text-fg">
        {job?.text}
        {job && job.hidden > 0 && (
          <strong className="mt-1 block font-semibold">{formatApprovalCut(job.hidden)}</strong>
        )}
      </p>
      {review.state === "closed" && (
        <>
          <CardSmallButton className="mt-2.5" onClick={() => setExpanded(true)}>
            Show full text
          </CardSmallButton>
          <p className="m-0 mt-3 text-fg-muted">Show the full text to create it.</p>
        </>
      )}
      {outsideText && (
        <p className="m-0 mt-3 text-pretty text-fg-muted">
          {botName} had read text from outside Sigo before it wrote this. Check that it is what you
          asked for.
        </p>
      )}
      {offline && (
        <div role="status" className="mt-3.5 rounded-card bg-fill-faint px-3.5 py-3">
          <p className="m-0 text-body-lg font-semibold">Computer offline</p>
          <p className="m-0 mt-0.5 text-fg-muted">
            You can create {name} when {computer} is back.
          </p>
        </div>
      )}
      {problem && <CardProblem>{problem}</CardProblem>}
      <CardFooter>
        <CardActions>
          <CardButton
            tone="second"
            disabled={off}
            onClick={() => onAnswer({ decision: "not_now" })}
          >
            Not now
          </CardButton>
          <CardButton
            tone="main"
            disabled={!canCreate}
            shortcut={canCreate ? "card" : undefined}
            onClick={create}
          >
            {pending ? "Creating\u2026" : problem ? "Try again" : "Create"}
          </CardButton>
        </CardActions>
      </CardFooter>
    </DecisionCardSurface>
  );
}
