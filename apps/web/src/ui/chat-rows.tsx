import { elapsed, timeOfDay, type ChatTerminal } from "@sigo/conversations/client";
import {
  ChatNoticeTone,
  ChatWorkState,
  type ChatAgent,
  type ChatFileChange,
  type ChatNotice,
  type ChatRow,
  type ChatSteps,
  type ChatYou,
} from "@sigo/daemon-protocol";
import { ImageIcon } from "lucide-react";
import type * as React from "react";

import { ChangedFile, ChatDiffCounts, QUIET_BUTTON, type OpenChatFile } from "./chat-lines.tsx";
import { ChatDetailBody, ChatStepLine, OpeningLine } from "./chat-step.tsx";
import { ReplyMarkdown } from "./code/reply-markdown.tsx";
import { copyText } from "./lib/clipboard.ts";
import { cn } from "./lib/utils.ts";
import { useCopied } from "./use-copied.ts";

// The rows of a conversation (ChatThread and ChatBlocks boards), drawn as the Host daemon sends them.

/** What a row can do beside opening in place; each part is left out where nothing can show it. */
export interface ChatRowActions {
  readonly chat: ChatTerminal;
  readonly onOpenFile?: OpenChatFile | undefined;
  readonly onViewChanges?: (() => void) | undefined;
  /** Draws an image a message was sent with, over an icon that shows until it loads. */
  readonly renderImage?: ((path: string) => React.ReactNode) | undefined;
  /** Asks the agent to take back the changes of the last turn. */
  readonly onUndo?: ((files: readonly ChatFileChange[]) => void) | undefined;
}

export function ChatRowView({ row, ...actions }: { readonly row: ChatRow } & ChatRowActions) {
  const { kind, end } = row;
  const said = kind.case === "reply" ? kind.value.text : undefined;
  if (!end) return <RowBody row={row} {...actions} />;
  return (
    <div className="group/turn relative flex min-w-0 flex-col gap-4">
      <RowBody row={row} {...actions} />
      {end.files.length > 0 && <ChatChanges files={end.files} {...actions} />}
      <TurnNote text={said}>
        {[
          end.at > 0 && timeOfDay(end.at),
          end.durationMs > 0 && `worked for ${elapsed(end.durationMs)}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </TurnNote>
    </div>
  );
}

function RowBody({ row, ...actions }: { readonly row: ChatRow } & ChatRowActions) {
  const { kind } = row;
  switch (kind.case) {
    case "you":
      return <YouRow row={row} you={kind.value} {...actions} />;
    case "reply":
      return <ReplyMarkdown text={kind.value.text} />;
    case "steps":
      return <StepsRow row={row} steps={kind.value} {...actions} />;
    case "agent":
      return <AgentRow row={row} agent={kind.value} {...actions} />;
    case "notice":
      return <NoticeRow row={row} notice={kind.value} {...actions} />;
    default:
      return null;
  }
}

/** Under a message, with the pointer on it: a time and Copy. They take no space, so nothing moves. */
function TurnNote({
  text,
  side = "start",
  children,
}: {
  readonly text: string | undefined;
  readonly side?: "start" | "end";
  readonly children: React.ReactNode;
}) {
  const [copied, copy] = useCopied();
  return (
    <div
      data-slot="chat-turn-note"
      className={cn(
        "pointer-events-none absolute top-full flex h-6 items-center gap-3 text-label text-fg-subtle tabular-nums opacity-0 transition-opacity group-focus-within/turn:pointer-events-auto group-focus-within/turn:opacity-100 group-hover/turn:pointer-events-auto group-hover/turn:opacity-100",
        side === "end" ? "right-0" : "left-0",
      )}
    >
      {children}
      {text && (
        <button
          type="button"
          onClick={() =>
            copy(() => copyText(text, "The message was not copied. Select it and copy it."))
          }
          className="cursor-pointer rounded-inner border-0 bg-transparent p-0 text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      )}
    </div>
  );
}

const NO_IMAGES: readonly string[] = [];

/** What a person wrote, in a bubble at the right, under the images it was sent with. */
export function ChatBubble({
  text,
  images = NO_IMAGES,
  onOpenFile,
  renderImage,
  children,
}: {
  readonly text: string;
  readonly images?: readonly string[];
  /** Under the bubble. */
  readonly children?: React.ReactNode;
} & Pick<ChatRowActions, "onOpenFile" | "renderImage">) {
  return (
    <div className="group/turn relative flex max-w-[78%] flex-col items-end gap-2 self-end">
      {images.length > 0 && (
        <div
          role="group"
          aria-label={images.length === 1 ? "1 image" : `${images.length} images`}
          className="flex flex-wrap justify-end gap-2"
        >
          {images.map((path) => (
            <SentImage key={path} path={path} onOpenFile={onOpenFile} renderImage={renderImage} />
          ))}
        </div>
      )}
      {text && (
        <div className="rounded-bubble bg-fill-regular px-4 py-2.5 wrap-anywhere whitespace-pre-wrap">
          {text}
        </div>
      )}
      {children}
    </div>
  );
}

function SentImage({
  path,
  onOpenFile,
  renderImage,
}: { readonly path: string } & Pick<ChatRowActions, "onOpenFile" | "renderImage">) {
  const look =
    "relative grid h-28 w-42 flex-none place-items-center overflow-hidden rounded-card border-0 bg-fill-regular p-0";
  const name = path.split(/[\\/]/u).findLast(Boolean) ?? path;
  const image = (
    <>
      <ImageIcon aria-hidden="true" className="size-5 text-fg-subtle" />
      {renderImage && <span className="absolute inset-0">{renderImage(path)}</span>}
    </>
  );
  return onOpenFile ? (
    <button
      type="button"
      aria-label={`Open image ${name}`}
      onClick={() => onOpenFile({ file: path })}
      className={cn(
        look,
        "cursor-zoom-in focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
      )}
    >
      {image}
    </button>
  ) : (
    <div role="img" aria-label={`Image ${name}`} className={look}>
      {image}
    </div>
  );
}

function YouRow({
  row,
  you,
  chat,
  onOpenFile,
  renderImage,
}: { readonly row: ChatRow; readonly you: ChatYou } & ChatRowActions) {
  return (
    <>
      <ChatBubble
        text={you.text}
        images={you.images}
        onOpenFile={onOpenFile}
        renderImage={renderImage}
      >
        <TurnNote text={you.text} side="end">
          {row.at > 0 && timeOfDay(row.at)}
        </TurnNote>
      </ChatBubble>
      {/* What a command printed is its answer, so it stands there already. */}
      {you.command && row.opens && (
        <ChatDetailBody
          chat={chat}
          id={row.id}
          version={row}
          label="Output"
          className="pt-0"
          onOpenFile={onOpenFile}
        />
      )}
    </>
  );
}

function StepsRow({
  row,
  steps,
  chat,
  onOpenFile,
}: { readonly row: ChatRow; readonly steps: ChatSteps } & ChatRowActions) {
  // A single step says what it was itself, and opens by its own id.
  if (steps.step) return <ChatStepLine chat={chat} step={steps.step} onOpenFile={onOpenFile} />;
  return (
    <OpeningLine
      body={
        row.opens && (
          <ChatDetailBody
            chat={chat}
            id={row.id}
            version={row}
            label="Output"
            onOpenFile={onOpenFile}
          />
        )
      }
    >
      <span className="min-w-0 truncate">{steps.line}</span>
      {steps.problem && <span className="flex-none text-danger">{steps.problem}</span>}
    </OpeningLine>
  );
}

function AgentRow({
  row,
  agent,
  chat,
  onOpenFile,
}: { readonly row: ChatRow; readonly agent: ChatAgent } & ChatRowActions) {
  return (
    <OpeningLine
      className="gap-2 text-fg-muted"
      body={
        row.opens && (
          <ChatDetailBody
            chat={chat}
            id={row.id}
            version={row}
            label="What it found"
            onOpenFile={onOpenFile}
          />
        )
      }
    >
      <span className="flex-none font-medium text-fg">{agent.name}</span>
      <span
        className={cn("min-w-0 truncate", agent.state === ChatWorkState.RUNNING && "chat-light")}
      >
        {agent.task}
      </span>
      <span
        className={cn(
          "max-w-1/2 flex-none truncate tabular-nums",
          agent.state === ChatWorkState.FAILED ? "text-danger" : "text-fg-subtle",
        )}
      >
        {agent.line}
      </span>
    </OpeningLine>
  );
}

/** Something that happened to the conversation, in one quiet sentence; only what went wrong is in danger. */
function NoticeRow({
  row,
  notice: { text, code, tone },
  chat,
  onOpenFile,
}: { readonly row: ChatRow; readonly notice: ChatNotice } & ChatRowActions) {
  const line = (
    <OpeningLine
      body={
        row.opens && (
          <ChatDetailBody
            chat={chat}
            id={row.id}
            version={row}
            label="Details"
            onOpenFile={onOpenFile}
          />
        )
      }
    >
      <span
        className={cn("min-w-0 wrap-anywhere", tone === ChatNoticeTone.FAILED && "text-danger")}
      >
        {text}
      </span>
      {code && <span className="min-w-0 truncate font-mono text-body">{code}</span>}
    </OpeningLine>
  );
  if (tone !== ChatNoticeTone.DIVIDER) return line;
  return (
    <div className="flex items-start gap-2.5">
      <span aria-hidden="true" className="mt-2.5 h-px flex-1 bg-line-hair" />
      {line}
      <span aria-hidden="true" className="mt-2.5 h-px flex-1 bg-line-hair" />
    </div>
  );
}

/** The files a turn changed, with a way back and a way to all changes. */
function ChatChanges({
  files,
  onOpenFile,
  onViewChanges,
  onUndo,
}: { readonly files: readonly ChatFileChange[] } & ChatRowActions) {
  const sum = (count: (file: ChatFileChange) => number) =>
    files.reduce((total, file) => total + count(file), 0);
  return (
    <section
      aria-label="Files changed"
      className="rounded-card bg-fill-faint px-1.5 pt-2 pb-1.5 text-body"
    >
      <div className="flex min-h-7 items-center gap-2.5 pr-1 pb-0.5 pl-2.5 text-body-lg">
        <span className="font-medium">
          {files.length === 1 ? "1 file" : `${files.length} files`}
        </span>
        <ChatDiffCounts added={sum(({ added }) => added)} removed={sum(({ removed }) => removed)} />
        <span className="flex-1" />
        {onUndo && (
          <button
            type="button"
            onClick={() => onUndo(files)}
            className={cn(QUIET_BUTTON, "-ml-2 h-7 px-2")}
          >
            Undo
          </button>
        )}
        {onViewChanges && (
          <button
            type="button"
            onClick={onViewChanges}
            className={cn(QUIET_BUTTON, "-ml-2 h-7 px-2")}
          >
            View changes
          </button>
        )}
      </div>
      {files.map((file) => (
        <ChangedFile key={file.path} file={file} onOpenFile={onOpenFile} />
      ))}
    </section>
  );
}
