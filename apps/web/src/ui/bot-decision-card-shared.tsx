import { type BotDecisionCardView, type ErrorDecisionPayload } from "@sigo/bots/contract";
import {
  AlertTriangle,
  HelpCircle,
  Package,
  Plug,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";

import { cn } from "./lib/utils.ts";

export type InlineComposeMode = "reply" | "decline" | null;

export function visualStateOf(
  card: BotDecisionCardView,
  elsewhere: boolean,
): "open" | "resolved" | "resolvedElsewhere" | "stale" {
  if (card.status === "pending") return "open";
  if (card.status === "answered") return elsewhere ? "resolvedElsewhere" : "resolved";
  return "stale";
}

export function kindMetaOf(
  card: BotDecisionCardView,
  stale: boolean,
): {
  readonly label: string;
  readonly toneClass: string;
} {
  if (stale) {
    return {
      label: card.status === "expired" ? "Expired" : "Stale request",
      toneClass: "text-fg-subtle",
    };
  }
  switch (card.kind) {
    case "question":
      return {
        label: card.payload.proposal ? "Proposed Task" : "Question",
        toneClass: "text-status-attention",
      };
    case "guardrail":
      return { label: "Guardrail · needs approval", toneClass: "text-status-attention" };
    case "delivery":
      return { label: "To review", toneClass: "text-status-attention" };
    case "error":
      return { label: "Failed", toneClass: "text-danger" };
    case "setting":
      return { label: "Setting", toneClass: "text-fg-muted" };
    case "connector":
      return { label: card.payload.service, toneClass: "text-fg-subtle" };
  }
}

export function KindIcon({ kind }: { readonly kind: BotDecisionCardView["kind"] }) {
  switch (kind) {
    case "question":
      return <HelpCircle aria-hidden="true" className="size-3.5 flex-none" />;
    case "guardrail":
      return <ShieldAlert aria-hidden="true" className="size-3.5 flex-none" />;
    case "delivery":
      return <Package aria-hidden="true" className="size-3.5 flex-none" />;
    case "error":
      return <AlertTriangle aria-hidden="true" className="size-3.5 flex-none" />;
    case "setting":
      return <SlidersHorizontal aria-hidden="true" className="size-3.5 flex-none" />;
    case "connector":
      return <Plug aria-hidden="true" className="size-3.5 flex-none" />;
  }
}

export function TurnErrorBody({
  payload,
  botName,
  stale,
}: {
  readonly payload: ErrorDecisionPayload;
  readonly botName: string;
  readonly stale: boolean;
}) {
  if (payload.cause === "interrupted") {
    return (
      <>
        <p className="m-0 text-body whitespace-pre-wrap">{payload.summary}</p>
        {payload.quote && (
          <blockquote
            data-slot="decision-quote"
            className="m-0 border-l-2 border-line-control py-0.5 pl-2.5 text-body whitespace-pre-wrap text-fg-muted"
          >
            {payload.quote}
          </blockquote>
        )}
        <p className="m-0 text-label text-fg-subtle">
          {botName} does not rerun it on its own, because it may have already run tools.
          {payload.retryItemId !== undefined && " Retry sends it again."}
          {payload.retryTurnId !== undefined && " Retry runs it again."}
        </p>
      </>
    );
  }
  const tail = payload.outputTail ?? [];
  return (
    <>
      <p className="m-0 text-body whitespace-pre-wrap">{payload.summary}</p>
      {tail.length > 0 && (
        <section aria-label="Last output" className="flex flex-col gap-1.5">
          <h4 className="m-0 text-label font-semibold text-fg-muted">
            Last output from {payload.agentLabel ?? "the agent"}
          </h4>
          <pre
            className={cn(
              "m-0 rounded-inner bg-surface-terminal px-2.5 py-2 font-mono text-label break-all whitespace-pre-wrap",
              stale ? "text-fg-terminal-dim" : "text-fg-terminal",
            )}
          >
            {tail.join("\n")}
          </pre>
        </section>
      )}
      <p className="m-0 text-label text-fg-subtle">
        {payload.retryItemId !== undefined && "Retry sends your last message again. "}If it keeps
        failing, switch {botName} to another model.
      </p>
    </>
  );
}

export const BTN_BASE =
  "inline-flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-capsule border-0 px-3.5 text-label font-semibold whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-60";
