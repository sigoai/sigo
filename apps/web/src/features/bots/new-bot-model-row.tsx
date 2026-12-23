import type { CliSubscriptionKind, CodingPlanReadiness } from "@sigo/model-access/contract";
import { readinessLabel } from "@sigo/model-access/headless";
import { useState } from "react";

import { cn } from "../../ui/index.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

/**
 * `Bot model` line of the New Bot dialog (DeskBotNew `model=autoPicked / noModel`, decision 0122):
 * the coding plan Host daemon picks for the new Bot, with `Change` to choose another one. Showing it
 * refreshes discovery, so the pick reflects agents installed or signed in since.
 */
export function NewBotModelRow({
  environmentId,
  codingPlans,
  autoPicked,
  chosen,
  computerLabel,
  onChoose,
}: {
  readonly environmentId: string;
  readonly codingPlans: readonly CodingPlanReadiness[];
  /** The first Ready coding plan, which Host daemon gives the new Bot unless the owner changes it. */
  readonly autoPicked: CodingPlanReadiness | undefined;
  /** The coding plan the owner chose here instead, if any. */
  readonly chosen: CliSubscriptionKind | null;
  readonly computerLabel: string;
  readonly onChoose: (codingPlan: CliSubscriptionKind) => void;
}) {
  useDiscoveryRefreshOnMount(environmentId);
  const [expanded, setExpanded] = useState(false);
  const shown = codingPlans.find((plan) => plan.codingPlan === chosen) ?? autoPicked;
  const name = shown?.displayName ?? "No model ready";
  const note = !shown
    ? `Nothing is signed in on ${computerLabel}. You can connect one after Create.`
    : shown === autoPicked
      ? "Coding plan · Ready · picked automatically"
      : `Coding plan · ${readinessLabel(shown.readiness)}`;
  const ready = shown?.readiness.state === "ready";

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label text-fg-muted">Bot model</span>
      <div
        data-slot="new-bot-model"
        data-coding-plan={shown?.codingPlan ?? "none"}
        className="flex flex-col gap-2 rounded-card bg-fill-regular py-1.5 pr-1.5 pl-3.5"
      >
        <div className="flex min-h-8 items-center gap-2.5">
          <span
            aria-hidden="true"
            className={cn(
              "size-1.75 flex-none rounded-capsule",
              ready ? "bg-status-done" : "bg-status-attention",
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="leading-4.5 font-semibold text-fg">{name}</span>
            <span className="text-caption text-fg-muted">{note}</span>
          </span>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="h-7 flex-none cursor-pointer rounded-capsule border-0 bg-transparent px-3 text-label font-medium text-accent underline underline-offset-2 transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            {expanded ? "Done" : shown ? "Change" : "Choose…"}
          </button>
        </div>
        {expanded && (
          <div role="radiogroup" aria-label="Coding plan" className="flex flex-wrap gap-1.5 pb-1">
            {codingPlans.map((plan) => (
              <button
                key={plan.codingPlan}
                type="button"
                role="radio"
                aria-checked={plan.codingPlan === shown?.codingPlan}
                onClick={() => onChoose(plan.codingPlan)}
                className={cn(
                  "h-7 cursor-pointer rounded-capsule border-0 px-3 text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  plan.codingPlan === shown?.codingPlan
                    ? "bg-accent font-semibold text-fg-on-accent"
                    : "bg-surface-popover font-medium text-fg-muted hover:text-fg",
                )}
              >
                {plan.displayName} · {readinessLabel(plan.readiness)}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
