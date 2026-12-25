import { AgentMark } from "./agent-mark.tsx";
import { cn } from "./lib/utils.ts";

// What stands in place of the messages while there are none (ChatThread board).

const BAR = "h-2.5 rounded-capsule bg-fill-faint";

/** The first rows are on their way: the shape of a conversation. */
export function ChatSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading the conversation"
      className="mx-auto box-border flex min-h-0 w-full max-w-180 flex-1 flex-col justify-end gap-5.5 px-5 pt-5 pb-6"
    >
      <span className="h-10.5 w-[46%] self-end rounded-bubble bg-fill-faint" />
      <span className="flex flex-col gap-3">
        <span className={cn(BAR, "w-[92%]")} />
        <span className={cn(BAR, "w-[84%]")} />
        <span className={cn(BAR, "w-[38%]")} />
      </span>
      <span className={cn(BAR, "w-[44%]")} />
      <span className="flex flex-col gap-3">
        <span className={cn(BAR, "w-[88%]")} />
        <span className={cn(BAR, "w-[61%]")} />
      </span>
    </div>
  );
}

const IDEAS = [
  "Fix the failing check",
  "Explain this repo to me",
  "Write a test for my last change",
] as const;

/** Nothing was said yet: a question, three ideas, and where the agent is, in one line. */
export function ChatIntro({
  agent,
  agentName,
  folder,
  onIdea,
}: {
  /** The agent's app id, for its mark. */
  readonly agent: string;
  readonly agentName: string;
  readonly folder: string | undefined;
  /** Puts the idea into the message field; absent for a device that may only look. */
  readonly onIdea: ((idea: string) => void) | undefined;
}) {
  const name = folder?.split(/[\\/]/).findLast(Boolean);
  return (
    <section
      aria-label="New conversation"
      className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 pb-10 text-center"
    >
      <AgentMark agent={agent} fallback="agent" aria-hidden className="size-8" />
      <h2 className="m-0 mt-4 mb-1 text-[1.25rem] leading-7 font-semibold">
        What should we work on?
      </h2>
      <p className="m-0 text-body-lg leading-5.25 text-fg-muted">
        {name ? `${agentName} is ready in ${name}.` : `${agentName} is ready.`}
      </p>
      {onIdea && (
        <div className="mt-3.5 flex flex-wrap justify-center gap-1">
          {IDEAS.map((idea) => (
            <button
              key={idea}
              type="button"
              onClick={() => onIdea(idea)}
              className="h-7.5 cursor-pointer rounded-row border-0 bg-transparent px-2.5 text-body text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
            >
              {idea}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** One sentence that says why there is no conversation here. */
export function ChatSentence({ children }: { readonly children: string }) {
  return (
    <p
      role="status"
      className="m-0 flex min-h-0 flex-1 items-center justify-center px-10 text-center text-body-lg leading-5.25 text-fg-muted"
    >
      {children}
    </p>
  );
}
