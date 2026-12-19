import { useLayoutEffect, useState, type RefObject } from "react";

export function TaskKeyboardFeedback({
  name,
  announcement,
}: {
  name?: string | undefined;
  announcement: string;
}) {
  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
      {name && (
        <div
          aria-hidden="true"
          data-slot="task-keyboard-hint"
          className="ring-hairline absolute inset-x-0 bottom-5 z-30 mx-auto flex w-fit items-center gap-4 rounded-capsule bg-surface-popover px-4 py-2 text-label text-fg-on-popover shadow-overlay ring-line-overlay"
        >
          <span className="font-semibold">Moving {name}</span>
          {[
            ["← →", "Column"],
            ["↑ ↓", "Position"],
            ["↵", "Drop"],
            ["Esc", "Cancel"],
          ].map(([key, label]) => (
            <span key={label} className="flex items-center gap-1.5 text-fg-muted">
              <kbd className="rounded-inner border border-line-control px-1 font-sans text-label">
                {key}
              </kbd>
              {label}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

export function useTaskMoveFocus(
  root: RefObject<HTMLElement | null>,
  reveal?: (id: string) => void,
) {
  const [pending, setPending] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!pending) return;
    let frame = 0;
    let attempts = 0;
    function focus() {
      if (attempts++ > 30) return;
      const target = [
        ...(root.current?.querySelectorAll<HTMLElement>("[data-task-move-focus]") ?? []),
      ].find((element) => element.dataset.taskMoveFocus === pending);
      if (!target) {
        reveal?.(pending!);
        frame = requestAnimationFrame(focus);
        return;
      }
      target.focus();
      setPending(null);
    }
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [pending, root, reveal]);
  return setPending;
}
