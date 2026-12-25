import { cn } from "./lib/utils.ts";

/** A message that belongs to the whole chat, on the card at its bottom: one bold sentence, one line, its buttons. */
export function ChatProblem({
  title,
  body,
  actions,
}: {
  readonly title: string;
  readonly body?: string;
  readonly actions: readonly CapsuleAction[];
}) {
  return (
    <section role="status" className="px-4.5 py-4 text-body leading-5">
      <p className="m-0 text-body-xl leading-5.5 font-semibold text-fg">{title}</p>
      {body && <p className="m-0 mt-0.5 wrap-anywhere text-fg-muted">{body}</p>}
      <CapsuleButtons actions={actions} className="mt-3" />
    </section>
  );
}

interface CapsuleAction {
  readonly label: string;
  readonly run: () => void;
}

/** Things Sigo itself offers to do; the first is the way on, so it is filled (rule A5). */
export function CapsuleButtons({
  actions,
  className,
}: {
  readonly actions: readonly CapsuleAction[];
  readonly className?: string;
}) {
  return (
    <div className={cn("flex flex-none flex-wrap gap-2", className)}>
      {actions.map(({ label, run }, index) => (
        <button
          key={label}
          type="button"
          onClick={run}
          className={cn(
            "h-8 cursor-pointer rounded-capsule border-0 px-3.5 text-body font-medium focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
            index === 0
              ? "bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90"
              : "bg-fill-regular text-fg hover:bg-fill-strong",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
