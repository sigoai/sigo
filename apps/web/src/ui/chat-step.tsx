import type { ChatTerminal } from "@sigo/conversations/client";
import { elapsed } from "@sigo/conversations/client";
import { useChatDetail } from "@sigo/conversations/headless";
import { ChatStepKind, ChatWorkState, type ChatDetail, type ChatStep } from "@sigo/daemon-protocol";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { ChatDiffCounts, ChatLines, type OpenChatFile } from "./chat-lines.tsx";
import { ReplyMarkdown } from "./code/reply-markdown.tsx";
import { cn } from "./lib/utils.ts";

// What the agent did, as quiet lines that read as sentences and open in place (ChatToolRow and ChatBlocks boards).

/** Lines a body shows before it offers all of them. */
const BODY_LINES = 12;

const TEXT_ACTION =
  "flex-none cursor-pointer rounded-inner border-0 bg-transparent p-0 text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

/** Right after the words it belongs to: right while closed, down while open. */
export function ChatChevron({ open }: { readonly open: boolean }) {
  return (
    <ChevronRight
      aria-hidden="true"
      strokeWidth={2.2}
      className={cn("size-2.75 flex-none self-center", open && "rotate-90")}
    />
  );
}

/** One line of text. With `body` it is a button that opens to it in place. */
export function OpeningLine({
  body,
  className,
  children,
}: {
  readonly body?: React.ReactNode;
  readonly className?: string;
  readonly children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const look = cn(
    "flex min-h-5 max-w-full items-baseline gap-1.5 border-0 bg-transparent p-0 text-left text-body-lg text-fg-subtle",
    open && "text-fg-muted",
    className,
  );
  if (!body) return <div className={look}>{children}</div>;
  return (
    <div className="flex min-w-0 flex-col items-start">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn(
          look,
          "cursor-pointer rounded-inner hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
        )}
      >
        {children}
        <ChatChevron open={open} />
      </button>
      {open && body}
    </div>
  );
}

/** What a step's body is, for a screen reader. */
const BODY_LABELS: Partial<Record<ChatStepKind, string>> = {
  [ChatStepKind.COMMAND]: "Output",
  [ChatStepKind.FILE]: "Part of the file",
  [ChatStepKind.EDIT]: "Changes",
  [ChatStepKind.SEARCH]: "Places found",
};

/** One step: what was done, to what, and how it ended when it did not simply end. */
export function ChatStepLine({
  chat,
  step,
  onOpenFile,
}: {
  readonly chat: ChatTerminal;
  readonly step: ChatStep;
  readonly onOpenFile?: OpenChatFile | undefined;
}) {
  const running = step.state === ChatWorkState.RUNNING;
  const note = step.note || (step.state === ChatWorkState.STOPPED ? "stopped" : "");
  return (
    <OpeningLine
      body={
        step.opens && (
          <ChatDetailBody
            chat={chat}
            id={step.id}
            version={step}
            label={BODY_LABELS[step.kind] ?? "What it found"}
            onOpenFile={onOpenFile}
          />
        )
      }
    >
      <span className={cn("flex-none", running && "chat-light")}>{step.verb}</span>
      {step.subject && (
        <span
          className={cn(
            "min-w-0 truncate",
            step.kind === ChatStepKind.COMMAND && "font-mono text-body",
          )}
        >
          {step.subject}
        </span>
      )}
      {(step.added > 0 || step.removed > 0) && (
        <ChatDiffCounts added={step.added} removed={step.removed} />
      )}
      {note && <span className="flex-none">{`· ${note}`}</span>}
      {step.problem && <span className="flex-none text-danger">{step.problem}</span>}
      {running && (
        <>
          {step.durationMs > 0 && (
            <span className="flex-none tabular-nums">{elapsed(step.durationMs)}</span>
          )}
          <span className="sr-only">, running</span>
        </>
      )}
    </OpeningLine>
  );
}

/** What is behind a line: read when it opens, and again when `version`, the row or the step, is another one. */
export function ChatDetailBody({
  chat,
  id,
  version,
  label,
  className,
  onOpenFile,
}: {
  readonly chat: ChatTerminal;
  readonly id: string;
  readonly version: unknown;
  readonly label: string;
  readonly className?: string;
  readonly onOpenFile?: OpenChatFile | undefined;
}) {
  const { detail, failed, retry } = useChatDetail(chat, id, version);
  if (!detail)
    return (
      <p role="status" className={cn("m-0 pt-2 pl-4 text-body-lg text-fg-subtle", className)}>
        {failed ? (
          <>
            This did not load.{" "}
            <button type="button" onClick={retry} className={TEXT_ACTION}>
              Try again
            </button>
          </>
        ) : (
          <span className="chat-light">Loading</span>
        )}
      </p>
    );
  return (
    <div className={cn("w-full pt-2", className)}>
      {(detail.steps.length > 0 || detail.text) && (
        <div className="flex flex-col gap-2 pl-4">
          {detail.steps.length > 0 && (
            <div role="group" aria-label="Steps" className="flex flex-col gap-1.5">
              {detail.steps.map((step) => (
                <ChatStepLine key={step.id} chat={chat} step={step} onOpenFile={onOpenFile} />
              ))}
            </div>
          )}
          {detail.text && (
            <ReplyMarkdown
              text={detail.text}
              className="max-w-[62ch] gap-2 text-body-lg leading-5.25 text-fg-muted"
            />
          )}
        </div>
      )}
      <DetailLines detail={detail} label={label} onOpenFile={onOpenFile} />
    </div>
  );
}

/** Output, a diff, part of a file or what a search found: at most twelve lines, then one way to all of it. */
function DetailLines({
  detail: { lines, foot, file, line, diff },
  label,
  onOpenFile,
}: {
  readonly detail: ChatDetail;
  readonly label: string;
  readonly onOpenFile: OpenChatFile | undefined;
}) {
  const [all, setAll] = useState(false);
  const cut = !all && lines.length > BODY_LINES;
  const open = file && onOpenFile;
  return (
    <>
      {lines.length > 0 && (
        <ChatLines lines={cut ? lines.slice(0, BODY_LINES) : lines} label={label} />
      )}
      {(foot || open || cut) && (
        <div className="flex items-center gap-3 pt-1.5 text-label text-fg-subtle tabular-nums">
          <span className="min-w-0 flex-1">{foot}</span>
          {open ? (
            <button
              type="button"
              className={TEXT_ACTION}
              onClick={() => open({ file, diff, ...(line > 0 && { line }) })}
            >
              {diff ? "Open changes" : "Open file"}
            </button>
          ) : (
            cut && (
              <button type="button" className={TEXT_ACTION} onClick={() => setAll(true)}>
                {`Show all ${lines.length} lines`}
              </button>
            )
          )}
        </div>
      )}
    </>
  );
}
