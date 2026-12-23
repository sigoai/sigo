import * as React from "react";

import { cn } from "./lib/utils.ts";

// Plan limit notice (board LimitNotice, ADR-0046, ADR-0052, decision 0105):
// inline status banner shown where a plan limit blocks an action (new Workspace, join as Member, Bot, Task, upload, history).

export type LimitNoticeKind =
  | "workspaces"
  | "join"
  | "bots"
  | "needsMax"
  | "guests"
  | "storage"
  | "history"
  | "tasksMember";

interface LimitNoticeVariant {
  readonly who: "owner" | "member" | "info";
  readonly title: string;
  readonly body: string;
  readonly cta?: string;
  readonly ask?: string;
}

const VARIANTS: Record<LimitNoticeKind, LimitNoticeVariant> = {
  workspaces: {
    who: "owner",
    title: "You own 1 of 1 Workspaces",
    body: "Free includes one Workspace you own. Delete one you’re done with, or upgrade for unlimited Workspaces.",
    cta: "Upgrade to Pro",
  },
  join: {
    who: "owner",
    title: "You’ve joined 1 of 1 Workspaces",
    body: "On Free, you can join one other Workspace as a Member. Upgrade to join more. Joining as a Guest is always free.",
    cta: "Upgrade to Pro",
  },
  bots: {
    who: "owner",
    title: "Free includes 1 Bot",
    body: "Iris is your Bot on Free. Pro adds up to 5 Bots and a cloud computer for when this Mac sleeps.",
    cta: "Upgrade to Pro",
  },
  needsMax: {
    who: "owner",
    title: "You have 5 of 5 Bots",
    body: "Max fits up to 20 Bots, 200 Routines and 4 hours of cloud computer a day.",
    cta: "Upgrade to Max",
  },
  guests: {
    who: "info",
    title: "Guests are free",
    body: "Guests can view, comment, and review, but can’t edit. Inviting guests is free on every plan.",
  },
  storage: {
    who: "owner",
    title: "Storage is full: 1 GB of 1 GB",
    body: "Remove large attachments to make room, or upgrade for 50 GB. Nothing you saved is removed.",
    cta: "Upgrade to Pro",
  },
  history: {
    who: "owner",
    title: "Free shows the last 7 days",
    body: "Older versions are kept, not deleted. Pro shows 90 days, Max shows everything.",
    cta: "Upgrade to Pro",
  },
  tasksMember: {
    who: "member",
    title: "Payments has 250 of 250 active Tasks",
    body: "Archive finished Tasks to make room, or ask Mei, who owns this Workspace.",
    ask: "Ask Mei",
  },
};

function GaugeIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
      className="size-4.5 flex-none text-status-attention"
    >
      <path d="M2.5 11.5a5.5 5.5 0 1 1 11 0" />
      <path d="M8 11.5l3-3.5" />
      <circle cx="8" cy="11.5" r=".9" fill="currentColor" stroke="none" />
    </svg>
  );
}

function InfoCircleIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
      className="size-4.5 flex-none text-fg-muted"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.25v3.75" />
      <circle cx="8" cy="5" r=".9" fill="currentColor" stroke="none" />
    </svg>
  );
}

const COMPARE_CLASS =
  "flex-none cursor-pointer border-0 bg-transparent px-1 text-label font-medium text-fg-muted no-underline outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus";

const UPGRADE_CLASS =
  "inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-primary px-3 text-label font-semibold text-fg-on-primary no-underline transition-opacity outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus";

const ASK_CLASS =
  "inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-strong px-3 text-label font-medium text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

export interface LimitNoticeProps extends Omit<React.ComponentProps<"div">, "title"> {
  readonly kind: LimitNoticeKind;
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly cta?: string | undefined;
  readonly compareHref?: string | undefined;
  readonly upgradeHref?: string | undefined;
  readonly onComparePlans?: (() => void) | undefined;
  readonly onUpgrade?: (() => void) | undefined;
  readonly askLabel?: string | undefined;
  readonly onAsk?: (() => void) | undefined;
}

export function LimitNotice({
  kind,
  title,
  body,
  cta,
  compareHref,
  upgradeHref,
  onComparePlans,
  onUpgrade,
  askLabel,
  onAsk,
  className,
  ...props
}: LimitNoticeProps) {
  const preset = VARIANTS[kind];
  const resolvedTitle = title ?? preset.title;
  const resolvedBody = body ?? preset.body;
  const resolvedCta = cta ?? preset.cta ?? "Upgrade to Pro";
  const resolvedAsk = askLabel ?? preset.ask ?? "Ask Owner";

  return (
    <div
      role="status"
      data-slot="limit-notice"
      data-kind={kind}
      className={cn(
        "ring-hairline flex flex-wrap items-center gap-3 rounded-card bg-fill-regular py-3 pr-3 pl-3.5 text-body text-fg ring-line-hair ring-inset",
        className,
      )}
      {...props}
    >
      {preset.who === "info" ? <InfoCircleIcon /> : <GaugeIcon />}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-semibold text-fg">{resolvedTitle}</span>
        <span className="text-label text-fg-muted">{resolvedBody}</span>
      </span>

      {preset.who === "owner" && (
        <span className="flex flex-none items-center gap-3">
          {compareHref !== undefined ? (
            <a href={compareHref} onClick={onComparePlans} className={COMPARE_CLASS}>
              Compare plans
            </a>
          ) : (
            <button type="button" onClick={onComparePlans} className={COMPARE_CLASS}>
              Compare plans
            </button>
          )}
          {upgradeHref !== undefined ? (
            <a href={upgradeHref} onClick={onUpgrade} className={UPGRADE_CLASS}>
              {resolvedCta}
            </a>
          ) : (
            <button type="button" onClick={onUpgrade} className={UPGRADE_CLASS}>
              {resolvedCta}
            </button>
          )}
        </span>
      )}

      {preset.who === "member" && (
        <button type="button" onClick={onAsk} className={ASK_CLASS}>
          {resolvedAsk}
        </button>
      )}
    </div>
  );
}
