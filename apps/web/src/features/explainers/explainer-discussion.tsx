import type { FollowUp, SelectionRect } from "@sigo/explainers/contract";
import { Link } from "@tanstack/react-router";
import { ArrowUp, Clock, MessageSquare, Quote, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { Button, TabsContent } from "../../ui/index.ts";
import { terminalLink } from "../terminals/terminal-links.ts";
import type { FollowUpComputer } from "./use-explainer-follow-ups.ts";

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
            <Button type="button" size="small" variant="accent" onClick={ask}>
              Ask
            </Button>
          )}
          {comment && (
            <Button type="button" size="small" variant={ask ? "ghost" : "accent"} onClick={comment}>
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

export function ComputerPicker({
  computers,
  selected,
  onSelect,
}: {
  computers: FollowUpComputer[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  return (
    <select
      aria-label="Answering computer"
      className="min-w-0 flex-1 rounded-inner bg-surface-popover text-body-sm text-fg-on-popover"
      value={selected}
      onChange={(event) => onSelect(event.currentTarget.value)}
    >
      <option value="">Choose a computer</option>
      {computers.map(({ id, name }) => (
        <option key={id} value={id}>
          New agent on {name}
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
  pending,
  error,
  errorMessage,
  send,
}: {
  computers: FollowUpComputer[];
  computer: FollowUpComputer | undefined;
  choose: (id: string) => void;
  trust: "checking" | "trusted" | "untrusted";
  pending: boolean;
  error: boolean;
  errorMessage?: string | undefined;
  send: (question: string) => void;
}) {
  const [question, setQuestion] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const allowed = Boolean(computer && trust === "trusted" && question.trim() && !pending);
  let note;
  if (trust === "checking") note = "Checking whether this computer trusts this device.";
  if (computer && trust === "untrusted")
    note = computer.online
      ? `This device is not trusted by ${computer.name} yet. Approve it there to send questions.`
      : `Connect to ${computer.name} to verify whether it trusts this device.`;
  if (computer && trust === "trusted" && !computer.online)
    note = `${computer.name} is offline. Your question will wait here.`;
  if (error) note = errorMessage || "Couldn't save your question. Try again.";
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (allowed && event.nativeEvent.isTrusted) send(question.trim());
  }
  return (
    <form
      onSubmit={submit}
      aria-label="Ask a follow-up"
      role="dialog"
      className="grid w-105 max-w-full gap-2 rounded-panel bg-surface-popover p-3 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <textarea
        ref={input}
        value={question}
        onChange={(event) => setQuestion(event.currentTarget.value)}
        aria-label="Your question"
        placeholder="Ask about this selection"
        maxLength={4000}
        rows={3}
        className="w-full resize-none border-0 bg-transparent px-1 text-body-lg outline-none"
      />
      {note && (
        <p role="status" className="m-0 px-1 text-body-sm text-fg-muted">
          {note}
        </p>
      )}
      <div className="flex items-center gap-2">
        <ComputerPicker computers={computers} selected={computer?.id ?? ""} onSelect={choose} />
        <span className="shrink-0 text-body-sm text-fg-muted">Only you</span>
        <Button
          type="submit"
          size="small"
          variant="accent"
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

export function FollowUpThreads({
  items,
  computers,
  marks,
  withdraw,
  renderRetarget,
  openVersion,
  failed,
  errorMessage,
  pending,
}: {
  items: FollowUp[];
  computers: FollowUpComputer[];
  marks: ReadonlyMap<string, unknown> | undefined;
  withdraw: (item: FollowUp) => void;
  renderRetarget: (item: FollowUp) => ReactNode;
  openVersion: (version: number) => void;
  failed: boolean;
  errorMessage?: string | undefined;
  pending: boolean;
}) {
  return (
    <>
      <p className="my-2 text-body-sm text-fg-muted">Only you can see these.</p>
      {failed && (
        <p role="status" className="text-body-sm text-fg-muted">
          {errorMessage || "Couldn't load or update follow-ups. Try again."}
        </p>
      )}
      {!items.length && !failed && (
        <p className="text-body text-fg-muted">
          {pending ? "Opening follow-ups" : "Select text or a diagram to ask a question."}
        </p>
      )}
      {items.map((item) => {
        const lost = marks && !marks.has(item.followUpId);
        const name = computers.find(({ id }) => id === item.environmentId)?.name ?? "computer";
        return (
          <article
            key={item.followUpId}
            className="mb-2 grid gap-2 rounded-panel bg-fill-faint p-3"
            aria-label="Follow-up"
          >
            <blockquote className="m-0 flex items-start gap-1.5 text-body-sm wrap-anywhere text-fg-muted">
              <Quote aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
              <span>
                {lost ? (
                  <>
                    <s>{item.anchor.quote}</s>{" "}
                    <span className="whitespace-nowrap">From v{item.version}</span>
                  </>
                ) : (
                  item.anchor.quote
                )}
              </span>
            </blockquote>
            <p className="m-0 text-body font-medium">You</p>
            <p className="m-0 text-body wrap-anywhere whitespace-pre-wrap">{item.question}</p>
            {item.status === "waiting" ? (
              <div className="flex flex-wrap items-center gap-1.5 text-body-sm text-fg-muted">
                <Clock className="size-3.5" aria-hidden="true" /> Waiting for {name}
                <Button
                  type="button"
                  size="small"
                  variant="ghost"
                  onClick={() => withdraw(item)}
                  disabled={pending}
                >
                  Withdraw
                </Button>
                {renderRetarget(item)}
              </div>
            ) : (
              <FollowUpOutcome item={item} retry={renderRetarget} />
            )}
            {item.publishedVersion && (
              <Button
                type="button"
                size="small"
                variant="ghost"
                className="justify-self-start"
                onClick={() => item.publishedVersion && openVersion(item.publishedVersion)}
              >
                See it in v{item.publishedVersion}
              </Button>
            )}
          </article>
        );
      })}
    </>
  );
}

function FollowUpOutcome({
  item,
  retry,
}: {
  item: FollowUp;
  retry: (item: FollowUp) => ReactNode;
}) {
  if (item.status === "answered") {
    return (
      <div className="grid gap-1 text-body">
        <p className="m-0 text-body-sm font-medium text-fg-muted">New agent</p>
        <p className="m-0 wrap-anywhere whitespace-pre-wrap">{item.answer}</p>
      </div>
    );
  }
  if (item.status === "active") {
    return (
      <div className="flex items-center gap-2 text-body-sm text-fg-muted">
        In progress
        {item.terminal && (
          <Link {...terminalLink({ environmentId: item.environmentId, ...item.terminal })}>
            Open
          </Link>
        )}
      </div>
    );
  }
  if (item.status === "failed") {
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-body-sm text-fg-muted">
        {item.failure === "repository-unavailable"
          ? "The repository is unavailable on this computer."
          : item.failure === "agent-exited"
            ? "The agent stopped before answering."
            : "The computer couldn't deliver this follow-up."}
        {retry(item)}
      </div>
    );
  }
  return <span className="text-body-sm text-fg-muted">Withdrawn</span>;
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
