import {
  isTurnErrorCard,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  FileText,
  Lock,
  MonitorOff,
  Moon,
  Play,
} from "lucide-react";
import type * as React from "react";

import { BTN_BASE, TurnErrorBody } from "./bot-decision-card-shared.tsx";
import { cn } from "./lib/utils.ts";

export interface DecisionBodyProps {
  readonly card: BotDecisionCardView;
  readonly isStale: boolean;
  readonly disabled: boolean;
  readonly botName: string | undefined;
  readonly settingContent: React.ReactNode | undefined;
  readonly previewBusy: boolean;
  readonly onAnswer: ((answer: BotDecisionAnswer) => void) | undefined;
  readonly onOpenTerminal: (() => void) | undefined;
  readonly onOpenPreview: (() => void) | undefined;
  readonly onWakePreview: (() => void) | undefined;
  readonly onOpenFileDiff: ((filePath?: string) => void) | undefined;
  readonly onOpenMedia: ((mediaId: string) => void) | undefined;
}

/** The type-specific body of an open Bot Decision card. */
export function DecisionBody({
  card,
  isStale,
  disabled,
  botName,
  settingContent,
  previewBusy,
  onAnswer,
  onOpenTerminal,
  onOpenPreview,
  onWakePreview,
  onOpenFileDiff,
  onOpenMedia,
}: DecisionBodyProps) {
  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;

  return (
    <>
      {/* Question body */}
      {card.kind === "question" && (
        <>
          <p className="m-0 text-body whitespace-pre-wrap">{card.payload.prompt}</p>
          <div role="group" aria-label="Quick options" className="flex flex-col gap-1.5">
            {card.payload.options.map((opt) => (
              <button
                key={opt.key}
                type="button"
                disabled={disabled}
                data-slot="decision-question-option"
                data-option-key={opt.key}
                onClick={() => onAnswer?.({ kind: "option", optionKey: opt.key, label: opt.label })}
                className="flex min-h-7.5 cursor-pointer items-center gap-2.5 rounded-capsule border-0 bg-surface-popover px-3.5 py-1 text-left text-body text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled"
              >
                <span className="font-mono text-caption text-fg-subtle">{opt.key}</span>
                <span className="min-w-0 flex-1">{opt.label}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {/* Guardrail body */}
      {card.kind === "guardrail" && (
        <>
          <div
            data-slot="guardrail-rule-box"
            className={cn(
              "flex flex-col gap-0.5 rounded-inner px-2.5 py-2",
              isStale ? "bg-fill-faint" : "bg-status-attention-dim",
            )}
          >
            <span className="text-label text-fg-muted">Trigger rule</span>
            <span className="text-body font-medium">{card.payload.ruleLabel}</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-label text-fg-subtle">Pending action</span>
            <pre
              className={cn(
                "m-0 rounded-inner bg-surface-terminal px-2.5 py-2 font-mono text-label break-all whitespace-pre-wrap",
                isStale ? "text-fg-terminal-dim" : "text-fg-terminal",
              )}
            >
              {card.payload.actionCommand}
            </pre>
            {card.payload.detail && (
              <span className="text-label text-fg-subtle">{card.payload.detail}</span>
            )}
          </div>
        </>
      )}

      {/* Turn Error body: model failure or interrupted turn (decision 0122) */}
      {turnError && (
        <TurnErrorBody payload={turnError} botName={botName ?? "The Bot"} stale={isStale} />
      )}

      {/* Error / Failed body */}
      {card.kind === "error" && turnError === undefined && (
        <>
          <p className="m-0 text-body whitespace-pre-wrap">{card.payload.summary}</p>
          {card.payload.tried.length > 0 && (
            <section aria-label="Tried so far" className="flex flex-col gap-1.5">
              <h4 className="m-0 text-label font-semibold text-fg-muted">Tried so far</h4>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {card.payload.tried.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-body">
                    <span
                      aria-hidden="true"
                      className="mt-2 size-1 flex-none rounded-capsule bg-fg-subtle"
                    />
                    <span className="min-w-0 flex-1">{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {card.payload.logRef && (
            <div className="flex items-center gap-2 rounded-inner bg-surface-card-dim px-2.5 py-1.5 text-fg-muted ring-1 ring-line-hair">
              <FileText aria-hidden="true" className="size-3.5 flex-none" />
              <span className="min-w-0 flex-1 truncate font-mono text-caption">
                {card.payload.logRef}
              </span>
            </div>
          )}
        </>
      )}

      {/* Delivery body (Decision 0050 & BotDecisionCard.dc.html) */}
      {card.kind === "delivery" && (
        <>
          {card.payload.summary.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {card.payload.summary.map((line) => (
                <li key={line} className="flex items-start gap-2">
                  <span
                    aria-hidden="true"
                    className="mt-2 size-1 flex-none rounded-capsule bg-fg-subtle"
                  />
                  <span className="min-w-0 flex-1">{line}</span>
                </li>
              ))}
            </ul>
          )}
          {card.payload.criteria.length > 0 && (
            <section aria-label="Acceptance criteria" className="flex flex-col gap-1.5">
              <h4 className="m-0 text-label font-semibold text-fg-muted">
                Acceptance criteria{" "}
                <span className="font-normal text-fg-subtle">
                  {card.payload.criteria.filter((c) => c.status === "verified").length} /{" "}
                  {card.payload.criteria.length} verified
                </span>
              </h4>
              {card.payload.criteria.map((criterion) => (
                <div key={criterion.id} className="flex items-start gap-2">
                  {criterion.status === "verified" ? (
                    <CheckCircle2
                      aria-label="Met"
                      role="img"
                      className="mt-0.5 size-3.5 flex-none text-status-done"
                    />
                  ) : criterion.status === "failed" ? (
                    <AlertTriangle
                      aria-label="Failed"
                      role="img"
                      className="mt-0.5 size-3.5 flex-none text-danger"
                    />
                  ) : (
                    <CircleDashed
                      aria-label="Unverified"
                      role="img"
                      className="mt-0.5 size-3.5 flex-none text-fg-subtle"
                    />
                  )}
                  <span className="min-w-0 flex-1">{criterion.text}</span>
                  {criterion.note && (
                    <span className="flex-none text-label text-fg-subtle">{criterion.note}</span>
                  )}
                </div>
              ))}
            </section>
          )}
          {card.payload.checks.length > 0 && (
            <section aria-label="Checks" className="flex flex-wrap gap-1.5">
              {card.payload.checks.map((check) => (
                <span
                  key={check}
                  className="inline-flex h-5.5 items-center gap-1.5 rounded-capsule bg-fill-chip px-2 text-label text-fg-muted"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-1.5 rounded-capsule",
                      isStale ? "bg-fg-subtle" : "bg-status-done",
                    )}
                  />
                  {check}
                </span>
              ))}
            </section>
          )}
          {card.payload.media && card.payload.media.length > 0 && (
            <section
              aria-label="QA screenshots and recordings"
              data-slot="decision-media-grid"
              className="flex gap-2"
            >
              {card.payload.media.slice(0, 3).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-label={item.label}
                  data-slot="decision-media-item"
                  data-media-id={item.id}
                  onClick={() => onOpenMedia?.(item.id)}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 border-0 bg-transparent p-0 text-left text-inherit outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "relative flex h-21 w-full flex-col gap-1.25 overflow-hidden rounded-inner bg-surface-card-dim p-2 ring-1 ring-line-hair",
                      isStale && "saturate-0",
                    )}
                  >
                    {item.kind === "screenshot" && (item.dataUrl || item.assetPath) ? (
                      <img
                        src={item.dataUrl ?? item.assetPath}
                        alt=""
                        className="absolute inset-0 size-full object-cover"
                      />
                    ) : (
                      <>
                        <span className="h-1.5 w-2/5 rounded-capsule bg-fill-strong" />
                        <span className="h-1.25 w-4/5 rounded-capsule bg-fill-regular" />
                        <span className="h-1.25 w-3/5 rounded-capsule bg-fill-regular" />
                        <span className="mt-auto h-3.5 w-1/2 rounded-inner bg-accent-dim" />
                      </>
                    )}
                    {item.kind === "recording" && (
                      <span className="absolute inset-0 m-auto grid size-7 place-items-center rounded-capsule bg-fill-strong text-fg">
                        <Play aria-hidden="true" className="size-3 fill-current" />
                      </span>
                    )}
                  </span>
                  <span className="truncate text-label text-fg-subtle">{item.label}</span>
                </button>
              ))}
            </section>
          )}
          {card.payload.previewState && (
            <section
              aria-label="Live preview"
              data-slot="decision-live-preview"
              data-preview-state={card.payload.previewState}
              className="flex items-center gap-2.5 rounded-inner bg-surface-card-dim px-2.5 py-2 ring-1 ring-line-hair"
            >
              {card.payload.previewState === "asleep" ? (
                <Moon aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
              ) : card.payload.previewState === "unavailable" ? (
                <MonitorOff aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
              ) : (
                <Lock aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">
                  {card.payload.previewState === "unavailable"
                    ? "Not previewable"
                    : card.payload.previewState === "asleep"
                      ? "Preview asleep"
                      : (card.payload.previewTitle ?? "Live preview")}
                </span>
                <span className="text-label text-fg-subtle">
                  {card.payload.previewNote ??
                    (card.payload.previewState === "unavailable"
                      ? "No runnable web service for this change"
                      : card.payload.previewState === "asleep"
                        ? "Computer idle; wakes on demand"
                        : "End-to-end encrypted, opens only on your trusted devices")}
                </span>
              </span>
              {card.payload.previewState === "ready" && (
                <button
                  type="button"
                  disabled={disabled || previewBusy}
                  data-slot="decision-open-preview"
                  onClick={onOpenPreview}
                  className={cn(
                    BTN_BASE,
                    "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover",
                  )}
                >
                  {previewBusy ? "Opening…" : "Open preview"}
                </button>
              )}
              {card.payload.previewState === "asleep" && (
                <button
                  type="button"
                  disabled={disabled || previewBusy}
                  data-slot="decision-wake-preview"
                  onClick={onWakePreview ?? onOpenPreview}
                  className={cn(
                    BTN_BASE,
                    "bg-surface-popover font-medium text-fg shadow-rest ring-1 ring-line-hair hover:bg-fill-hover",
                  )}
                >
                  {previewBusy ? "Waking…" : "Wake and preview"}
                </button>
              )}
            </section>
          )}
          {card.payload.files && card.payload.files.length > 0 && (
            <section
              aria-label="Changes"
              data-slot="decision-changes"
              className="flex flex-col gap-1.5"
            >
              <h4 className="m-0 text-label font-semibold text-fg-muted">
                Changes{" "}
                <span className="font-normal text-fg-subtle">
                  {card.payload.totalFiles ?? card.payload.files.length}{" "}
                  {(card.payload.totalFiles ?? card.payload.files.length) === 1 ? "file" : "files"}
                </span>
              </h4>
              <div className="flex flex-col">
                {card.payload.files.slice(0, 3).map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    data-slot="decision-change-file"
                    data-file-path={file.path}
                    onClick={() => onOpenFileDiff?.(file.path)}
                    className="flex min-h-6.5 w-full cursor-pointer items-center gap-2 rounded-inner border-0 bg-transparent px-0.5 text-left font-mono text-caption text-fg-muted transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
                  >
                    <span className="min-w-0 flex-1 truncate text-fg-muted">{file.path}</span>
                    {file.binary ? (
                      <span className="flex-none text-caption text-fg-subtle">binary</span>
                    ) : (
                      <>
                        {file.oversized && (
                          <span className="flex-none text-caption text-fg-subtle">oversized</span>
                        )}
                        <span className="flex-none text-fg-diff-added">+{file.add}</span>
                        <span className="flex-none text-fg-diff-removed">−{file.del}</span>
                      </>
                    )}
                  </button>
                ))}
              </div>
              {(card.payload.totalFiles ?? card.payload.files.length) >
                Math.min(3, card.payload.files.length) && (
                <button
                  type="button"
                  data-slot="decision-changes-more"
                  onClick={() => onOpenFileDiff?.(undefined)}
                  className={cn(
                    "inline-flex min-h-6.5 cursor-pointer items-center self-start border-0 bg-transparent px-0.5 text-label font-normal outline-none hover:underline focus-visible:ring-2 focus-visible:ring-line-focus",
                    isStale ? "text-fg-subtle" : "text-accent",
                  )}
                >
                  {(card.payload.totalFiles ?? card.payload.files.length) -
                    Math.min(3, card.payload.files.length)}{" "}
                  more{" "}
                  {(card.payload.totalFiles ?? card.payload.files.length) -
                    Math.min(3, card.payload.files.length) ===
                  1
                    ? "file"
                    : "files"}
                </button>
              )}
            </section>
          )}
        </>
      )}

      {/* Setting body (extensible seam for SIGO-376/377) */}
      {card.kind === "setting" && (
        <>
          <p className="m-0 text-body whitespace-pre-wrap">{card.payload.prompt}</p>
          {settingContent}
        </>
      )}
    </>
  );
}
