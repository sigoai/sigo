import type {
  ExplainerCommentThread,
  FollowUpCommentQuote,
  FollowUpResponder,
  SelectionRect,
} from "@sigo/explainers/contract";
import { ArrowUp, MessageSquare, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { Button, cn, TabsContent } from "../../ui/index.ts";
import { agentDisplayName } from "./explainer-follow-up-threads.tsx";
import type { FollowUpComputer } from "./use-explainer-follow-ups.ts";

export { FollowUpThreads } from "./explainer-follow-up-threads.tsx";

export function DiscussionButton({
  count,
  open,
  toggle,
  label = "follow-ups",
}: {
  label?: string;
  count: number;
  open: boolean;
  toggle: () => void;
}) {
  return (
    <Button
      type="button"
      size="small"
      variant={open ? "secondary" : "ghost"}
      aria-expanded={open}
      aria-label={`Discussion, ${count} ${count === 1 ? label.slice(0, -1) : label}`}
      onClick={toggle}
      className="shrink-0 text-fg-muted"
    >
      <MessageSquare className="size-3.5" aria-hidden="true" />
      {count}
    </Button>
  );
}

export function SelectionOverlay({
  rect,
  composing,
  ask,
  comment,
  copy,
  dismiss,
  children,
}: {
  rect: SelectionRect;
  composing: boolean;
  ask?: () => void;
  comment?: () => void;
  copy: () => void;
  dismiss: () => void;
  children: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  useEffect(() => {
    const element = host.current;
    if (!element?.parentElement) return;
    const container = element.parentElement;
    function place() {
      if (!element) return;
      const { width, height } = element.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.left, container.clientWidth - width - 8));
      const below = rect.bottom + 8;
      const top = Math.max(
        8,
        below + height < container.clientHeight ? below : rect.top - height - 8,
      );
      setPosition({ top, left });
    }
    const observer = new ResizeObserver(place);
    observer.observe(container);
    observer.observe(element);
    place();
    return () => observer.disconnect();
  }, [rect]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing) dismiss();
    }
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [dismiss]);
  return (
    <div
      ref={host}
      className="absolute z-10 max-w-full"
      style={{ ...position, visibility: position ? "visible" : "hidden" }}
    >
      {composing ? (
        children
      ) : (
        <div
          role="toolbar"
          aria-label="Selection"
          className="flex gap-1 rounded-capsule bg-surface-popover p-1 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
        >
          {ask && (
            <Button type="button" size="small" variant="primary" onClick={ask}>
              Ask
            </Button>
          )}
          {comment && (
            <Button
              type="button"
              size="small"
              variant={ask ? "ghost" : "primary"}
              onClick={comment}
            >
              Comment
            </Button>
          )}
          <Button type="button" size="small" variant="ghost" onClick={copy}>
            Copy
          </Button>
        </div>
      )}
    </div>
  );
}

export function computerOptionLabel({
  computer,
  originEnvironmentId,
  originAgent,
  expectedResponder,
}: {
  computer: FollowUpComputer;
  originEnvironmentId?: string | undefined;
  originAgent?: "claude-code" | "codex" | undefined;
  expectedResponder?: FollowUpResponder | undefined;
}): string {
  const agent = agentDisplayName(originAgent);
  if (originEnvironmentId && computer.id === originEnvironmentId) {
    if (!computer.online) return `${agent} on ${computer.name}`;
    if (expectedResponder === "original-conversation") return `${agent}, original conversation`;
  }
  return `New agent on ${computer.name}`;
}

export function ComputerPicker({
  computers,
  selected,
  onSelect,
  originEnvironmentId,
  originAgent,
  expectedResponder,
}: {
  computers: FollowUpComputer[];
  selected: string;
  onSelect: (id: string) => void;
  originEnvironmentId?: string | undefined;
  originAgent?: "claude-code" | "codex" | undefined;
  expectedResponder?: FollowUpResponder | undefined;
}) {
  return (
    <select
      aria-label="Answering computer"
      className="min-w-0 flex-1 rounded-inner bg-surface-popover text-label text-fg-on-popover"
      value={selected}
      onChange={(event) => onSelect(event.currentTarget.value)}
    >
      <option value="">Choose a computer</option>
      {computers.map((computer) => (
        <option key={computer.id} value={computer.id}>
          {computerOptionLabel({
            computer,
            originEnvironmentId,
            originAgent,
            expectedResponder: computer.id === selected ? expectedResponder : undefined,
          })}
        </option>
      ))}
    </select>
  );
}

export function FollowUpComposer({
  computers,
  computer,
  choose,
  trust,
  expectedResponder,
  originalBusy,
  isOriginTarget,
  originEnvironmentId,
  originAgent,
  initialQuestion = "",
  commentQuotes,
  availableComments,
  onToggleComment,
  onCancel,
  pending,
  error,
  errorMessage,
  send,
}: {
  computers: FollowUpComputer[];
  computer: FollowUpComputer | undefined;
  choose: (id: string) => void;
  trust: "checking" | "trusted" | "untrusted";
  expectedResponder?: FollowUpResponder | undefined;
  originalBusy?: boolean | undefined;
  isOriginTarget?: boolean | undefined;
  originEnvironmentId?: string | undefined;
  originAgent?: "claude-code" | "codex" | undefined;
  initialQuestion?: string | undefined;
  commentQuotes?: readonly FollowUpCommentQuote[] | undefined;
  availableComments?: readonly ExplainerCommentThread[] | undefined;
  onToggleComment?: ((thread: ExplainerCommentThread) => void) | undefined;
  onCancel?: (() => void) | undefined;
  pending: boolean;
  error: boolean;
  errorMessage?: string | undefined;
  send: (question: string) => void;
}) {
  const [question, setQuestion] = useState(initialQuestion);
  const [edited, setEdited] = useState(false);
  const [lastInitial, setLastInitial] = useState(initialQuestion);
  if (initialQuestion !== lastInitial) {
    setLastInitial(initialQuestion);
    if (!edited) setQuestion(initialQuestion);
  }
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const allowed = Boolean(computer && trust === "trusted" && question.trim() && !pending);
  const agent = agentDisplayName(originAgent);
  let note;
  if (trust === "checking") note = "Checking whether this computer trusts this device.";
  if (computer && trust === "untrusted")
    note = computer.online
      ? `This device is not trusted by ${computer.name} yet. Approve it there to send questions.`
      : `Connect to ${computer.name} to verify whether it trusts this device.`;
  if (computer && trust === "trusted" && !computer.online)
    note = `${computer.name} is offline. Your question will wait here until it is back, or you can pick another computer.`;
  if (computer && trust === "trusted" && computer.online && isOriginTarget) {
    if (expectedResponder === "new-agent") {
      note = `The original conversation is gone. A new ${agent} starts with this page, its source note, and your question.`;
    } else if (originalBusy) {
      note = `${agent} is finishing its current turn. Your question goes in right after.`;
    }
  }
  if (error) note = errorMessage || "Couldn't save your question. Try again.";
  const quotedIds = new Set(commentQuotes?.map((item) => item.threadId));
  const mergeableComments =
    commentQuotes?.length && availableComments && onToggleComment
      ? availableComments.filter((thread) => thread.resolvedAt === null)
      : [];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (allowed && event.nativeEvent.isTrusted) send(question.trim());
  }
  return (
    <form
      onSubmit={submit}
      aria-label="Ask a follow-up"
      role="dialog"
      className={cn(
        "grid max-w-full min-w-0 gap-2 rounded-panel bg-surface-popover p-3 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay",
        commentQuotes?.length ? "w-full" : "w-105",
      )}
    >
      {commentQuotes && commentQuotes.length > 0 && (
        <div className="grid min-w-0 gap-1.5 rounded-card bg-fill-faint p-2 text-label leading-4.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-fg">
              Quoted {commentQuotes.length === 1 ? "comment" : `${commentQuotes.length} comments`}{" "}
              as reference
            </span>
            {onCancel && (
              <Button
                type="button"
                size="small"
                variant="ghost"
                iconOnly
                aria-label="Cancel asking about comment"
                onClick={onCancel}
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
          {commentQuotes.map((quote) => (
            <blockquote
              key={quote.threadId}
              className="m-0 border-s-2 border-line ps-2 wrap-anywhere text-fg-muted"
            >
              <span className="font-medium text-fg">{quote.authorName}:</span>{" "}
              {quote.messages.map((message) => message.text).join(" / ")}
            </blockquote>
          ))}
          {mergeableComments.length > 1 && onToggleComment && (
            <div className="flex flex-wrap items-center gap-1 pt-1">
              <span className="text-fg-subtle">Include:</span>
              {mergeableComments.map((thread) => {
                const included = quotedIds.has(thread.id);
                const author = thread.messages[0]?.authorName ?? "Workspace member";
                return (
                  <Button
                    key={thread.id}
                    type="button"
                    size="small"
                    variant={included ? "secondary" : "ghost"}
                    aria-pressed={included}
                    disabled={included && commentQuotes.length <= 1}
                    onClick={() => onToggleComment(thread)}
                  >
                    {author}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      )}
      <textarea
        ref={input}
        value={question}
        onChange={(event) => {
          setQuestion(event.currentTarget.value);
          setEdited(true);
        }}
        aria-label="Your question"
        placeholder="Ask about this selection"
        maxLength={4000}
        rows={3}
        className="w-full resize-none border-0 bg-transparent px-1 text-body-lg outline-none"
      />
      {note && (
        <p role="status" className="m-0 px-1 text-label leading-4.5 text-fg-muted">
          {note}
        </p>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <ComputerPicker
          computers={computers}
          selected={computer?.id ?? ""}
          onSelect={choose}
          originEnvironmentId={originEnvironmentId}
          originAgent={originAgent}
          expectedResponder={expectedResponder}
        />
        <span className="shrink-0 text-label text-fg-muted">Only you</span>
        <Button
          type="submit"
          size="small"
          variant="primary"
          iconOnly
          aria-label="Send"
          disabled={!allowed}
        >
          <ArrowUp aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}

export function DiscussionRailShell({
  title,
  tabs,
  close,
  children,
}: {
  title: string;
  tabs?: ReactNode;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <aside
      aria-label="Discussion"
      className="w-87 max-w-[46%] shrink-0 overflow-auto border-s border-line bg-surface-card p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-body-lg font-semibold">{tabs ? "Discussion" : title}</h2>
        <Button
          type="button"
          variant="ghost"
          size="small"
          iconOnly
          aria-label="Close discussion"
          onClick={close}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {tabs}
      {tabs ? <TabsContent value={title}>{children}</TabsContent> : children}
    </aside>
  );
}
