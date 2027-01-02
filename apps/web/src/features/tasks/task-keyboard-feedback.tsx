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
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
      {name && (
        <div
          aria-hidden="true"
          data-slot="task-keyboard-hint"
          className="ring-hairline absolute inset-x-0 bottom-[calc(--spacing(5)+var(--waiting-card,0rem))] z-30 mx-auto flex w-fit items-center gap-4 rounded-capsule bg-surface-popover px-4 py-2 text-label text-fg-on-popover shadow-overlay ring-line-overlay"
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
  resolveOccurrence?: (taskId: string) => string | undefined,
) {
  const [pending, setPending] = useState<{ occurrence: string; taskId: string } | null>(null);
  useLayoutEffect(() => {
    if (!pending) return;
    let frame = 0;
    let attempts = 0;
    function focus() {
      attempts += 1;
      const candidates = [
        ...(root.current?.querySelectorAll<HTMLElement>("[data-task-move-focus]") ?? []),
      ];
      const target =
        candidates.find((element) => element.dataset.taskMoveFocus === pending?.occurrence) ??
        (attempts > 2
          ? candidates.find(
              (element) =>
                element.closest<HTMLElement>("[data-task-id]")?.dataset.taskId === pending?.taskId,
            )
          : undefined) ??
        (attempts > 30 ? candidates[0] : undefined);
      if (!target) {
        if (attempts > 30) {
          root.current?.focus();
          setPending(null);
          return;
        }
        const occurrence =
          attempts > 2
            ? (resolveOccurrence?.(pending!.taskId) ?? pending!.occurrence)
            : pending!.occurrence;
        reveal?.(occurrence);
        frame = requestAnimationFrame(focus);
        return;
      }
      target.focus();
      setPending(null);
    }
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [pending, root, reveal, resolveOccurrence]);
  return setPending;
}
