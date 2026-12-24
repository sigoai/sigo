import type { TerminalElements } from "./terminal-input.ts";

/** Whether a drag brings files from outside the page. */
function bringsFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}

function refuse(event: DragEvent): void {
  // Another terminal, or another part of the page, may have taken it.
  if (event.defaultPrevented || !bringsFiles(event) || !event.dataTransfer) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "none";
}

/**
 * Takes files that are dropped on a terminal, which then gets the keyboard. A file dropped anywhere else in the page does nothing:
 * the browser would leave the page and open it.
 */
export function followImageDrop(
  { host, input }: TerminalElements,
  signal: AbortSignal,
  events: {
    /** Files are held over the terminal, or not any more. */
    readonly over: (over: boolean) => void;
    readonly dropped: (files: readonly File[]) => void;
  },
): void {
  const accept = (event: DragEvent) => {
    if (!bringsFiles(event) || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    events.over(true);
  };
  host.addEventListener("dragenter", accept, { signal });
  host.addEventListener("dragover", accept, { signal });
  host.addEventListener(
    "dragleave",
    ({ relatedTarget }) => {
      if (!(relatedTarget instanceof Node && host.contains(relatedTarget))) events.over(false);
    },
    { signal },
  );
  host.addEventListener(
    "drop",
    (event) => {
      events.over(false);
      if (!bringsFiles(event)) return;
      event.preventDefault();
      input.focus({ preventScroll: true });
      events.dropped([...(event.dataTransfer?.files ?? [])]);
    },
    { signal },
  );
  window.addEventListener("dragover", refuse, { signal });
  window.addEventListener("drop", refuse, { signal });
}
