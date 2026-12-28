import type { ChatAnswered, ChatOption, ChatRequest } from "@sigo/daemon-protocol";
import { Check, ChevronLeft } from "lucide-react";
import { lazy, Suspense, useEffect, useImperativeHandle, useRef, useState } from "react";
import type * as React from "react";

import { ChangedFile, ChatLines, type OpenChatFile } from "./chat-lines.tsx";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";
import type { RequestAnswers } from "./use-request-answers.ts";

// Markdown is large, and the first page shows cards before any chat is open.
const ReplyMarkdown = lazy(async () => {
  const { ReplyMarkdown: loaded } = await import("./code/reply-markdown.tsx");
  return { default: loaded };
});

/** A key pressed this soon was meant for what was here before (rule A6). */
export const KEYS_WAIT_MS = 600;

const QUESTION = "m-0 px-4.5 text-body-xl leading-5.5 wrap-anywhere";

/**
 * What an agent asks (RequestCard board): the question, what it is about, and the options as rows as wide as the card,
 * all alike (rule A5). Whoever shows the card draws its frame. A request that arrives moves no focus (decision 0191):
 * the person goes to the card, and only then do its keys work.
 */
export function RequestCard({
  request,
  answers: { question, step, count, ticked, problem, choose, back },
  keys = true,
  onOpenFile,
  ref,
}: {
  readonly request: ChatRequest;
  readonly answers: RequestAnswers;
  /** False while a message is being written: a digit belongs to it. */
  readonly keys?: boolean;
  readonly onOpenFile?: OpenChatFile | undefined;
  readonly ref?: React.Ref<HTMLElement> | undefined;
}) {
  const section = useRef<HTMLElement>(null);
  useImperativeHandle(ref, () => section.current ?? document.body, []);
  const shownAt = useRef(Number.POSITIVE_INFINITY);
  const asked = useRef<string>(undefined);
  const questionId = question?.id;
  useEffect(() => {
    // The next question is another card, even in the same place.
    shownAt.current = performance.now();
    // It took the place of the option that had the keyboard, which goes on in the card.
    if (asked.current === request.id && document.activeElement === document.body)
      section.current?.focus();
    asked.current = request.id;
  }, [request.id, questionId]);
  if (!question) return null;

  function onKeyDown(event: React.KeyboardEvent) {
    if (!keys || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!/^[1-9]$/.test(event.key) || performance.now() - shownAt.current < KEYS_WAIT_MS) return;
    const option = question?.options[Number(event.key) - 1];
    if (!option) return;
    event.preventDefault();
    choose(option);
  }

  const { files, about, command } = request;
  return (
    <section
      ref={section}
      aria-label="Waiting for reply"
      data-slot="request-card"
      // Focused when the chat opens because it needs the person (rule A16).
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="group/card flex min-w-0 flex-col pt-4 pb-2 text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
    >
      {count > 1 &&
        (step > 0 ? (
          <button
            type="button"
            aria-label={`Question ${step + 1} of ${count}. Back to question ${step}`}
            onClick={back}
            className="ml-3 flex h-6 cursor-pointer items-center gap-1 self-start rounded-inner border-0 bg-transparent px-1.5 text-label text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            <ChevronLeft aria-hidden="true" className="size-3" strokeWidth={2} />
            {`Question ${step + 1} of ${count}`}
          </button>
        ) : (
          <p className="m-0 flex h-6 items-center px-4.5 text-label text-fg-muted">
            {`Question 1 of ${count}`}
          </p>
        ))}
      <p className={cn(QUESTION, "font-semibold text-fg")}>{question.text}</p>
      {about && step === 0 && (
        <div className="mt-0.5 px-4.5">
          <Suspense fallback={<p className="m-0 text-body leading-5 text-fg-muted">{about}</p>}>
            <ReplyMarkdown text={about} className="gap-2 text-body leading-5 text-fg-muted" />
          </Suspense>
        </div>
      )}
      {question.several && (
        <p className="m-0 mt-0.5 px-4.5 text-body leading-5 text-fg-muted">
          You can choose more than one.
        </p>
      )}
      {command && (
        <pre
          aria-label="Will run"
          className="mx-4.5 mt-2.5 mb-0 rounded-row bg-fill-faint px-3 py-2.25 font-mono text-body leading-5 wrap-anywhere whitespace-pre-wrap"
        >
          {command}
        </pre>
      )}
      {files.length > 0 && (
        <div
          {...thinScrollPointer}
          className="thin-scroll mt-1.5 flex max-h-56 flex-col gap-1 overflow-y-auto px-2"
        >
          {files.map((file) => (
            <div key={file.path}>
              <ChangedFile file={file} onOpenFile={onOpenFile} />
              {file.lines.length > 0 && <ChatLines lines={file.lines} label="Changes" />}
            </div>
          ))}
        </div>
      )}
      {problem && (
        <p role="status" className="m-0 mt-2 px-4.5 text-body leading-5 text-danger">
          {problem}
        </p>
      )}
      {question.options.length > 0 && (
        <RequestOptions
          // Another question starts at its first option.
          key={question.id}
          options={question.options}
          ticked={question.several ? ticked : undefined}
          keys={keys}
          onChoose={choose}
        />
      )}
    </section>
  );
}

/** One tab stop. Arrows move between the options; Enter picks one only after they moved to it (rule A6). */
export function RequestOptions({
  options,
  ticked,
  keys,
  filled = false,
  onChoose,
}: {
  readonly options: readonly Pick<ChatOption, "id" | "label" | "description">[];
  /** Present when several answers fit. */
  readonly ticked: readonly string[] | undefined;
  readonly keys: boolean;
  /** Each row has its own fill, where no message field below says that an answer is due. */
  readonly filled?: boolean;
  readonly onChoose: (option: Pick<ChatOption, "id">) => void;
}) {
  const [entry, setEntry] = useState(0);
  const arrowed = useRef(false);
  const group = useRef<HTMLDivElement>(null);

  function onKeyDown(event: React.KeyboardEvent) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      arrowed.current = true;
      const rows = [...(group.current?.querySelectorAll("button") ?? [])];
      const from = rows.findIndex((row) => row === document.activeElement);
      rows[(from + step + rows.length) % rows.length]?.focus();
    } else if (event.key === "Enter" && (!arrowed.current || event.repeat)) event.preventDefault();
  }

  return (
    <div
      ref={group}
      role="group"
      aria-label="Options"
      onKeyDown={onKeyDown}
      {...thinScrollPointer}
      className={cn(
        "thin-scroll mt-1.5 flex flex-col px-2",
        filled && "gap-1",
        // A long list scrolls inside the card; the row that is cut shows that there is more.
        options.length > 6 && "max-h-56 overflow-y-auto",
      )}
    >
      {options.map((option, index) => {
        const on = ticked?.includes(option.id) ?? false;
        const key = index < 9 ? String(index + 1) : undefined;
        return (
          <button
            key={option.id}
            type="button"
            {...(ticked && { role: "checkbox", "aria-checked": on })}
            aria-keyshortcuts={keys && !ticked ? key : undefined}
            tabIndex={index === entry ? 0 : -1}
            onFocus={() => setEntry(index)}
            onClick={() => onChoose(option)}
            className={cn(
              "flex min-h-8.5 w-full flex-none cursor-pointer rounded-row border-0 py-1.75 pr-2.5 pl-0 text-left text-body-lg text-fg focus-visible:outline-none disabled:cursor-default disabled:text-fg-disabled",
              filled
                ? "bg-fill-faint enabled:hover:bg-fill-regular enabled:focus:bg-fill-regular"
                : "gap-2 bg-transparent hover:bg-fill-hover focus:bg-fill-hover",
            )}
          >
            {ticked ? (
              <span
                aria-hidden="true"
                className={cn(
                  "mx-1.75 my-0.5 box-border grid size-4 flex-none place-items-center rounded-tile",
                  on ? "bg-fill-primary text-fg-on-primary" : "border-[1.5px] border-line-control",
                )}
              >
                {on && <Check className="size-3" strokeWidth={2.4} />}
              </span>
            ) : (
              // Fainter while it does not work: it does with the focus on the card and nothing written (decision 0224).
              <span
                aria-hidden="true"
                className={cn(
                  "flex-none text-center text-body leading-5 text-fg-subtle tabular-nums opacity-55",
                  filled ? "w-6" : "w-7.5",
                  keys && "group-focus-within/card:opacity-100",
                )}
              >
                {key}
              </span>
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="wrap-anywhere">{option.label}</span>
              {option.description && (
                <span className="text-body wrap-anywhere text-fg-muted">{option.description}</span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Somebody else answered first: it says where and what for a moment, and takes no press (rule A13). */
export function AnsweredCard({ answered }: { readonly answered: ChatAnswered }) {
  const { question, answer, device } = answered;
  return (
    <section aria-label="Answered" data-slot="request-card" className="flex flex-col py-3.5">
      <p className={cn(QUESTION, "font-medium text-fg-muted")}>{question}</p>
      <p role="status" className="m-0 mt-0.5 flex gap-2 px-4.5 text-body-lg text-fg">
        <span className="flex-none text-fg-muted">
          {device ? `Answered on ${device}` : "Answered"}
        </span>
        <span className="min-w-0 wrap-anywhere">{answer}</span>
      </p>
    </section>
  );
}
