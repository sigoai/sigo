import { useEffect, useRef, type ReactNode } from "react";

// What a person does with the Activity of a Task before the Gallery takes its picture.

/** A field gets its focus and its text the way a person gives them. */
export function Written({
  text,
  reply = false,
  children,
}: {
  readonly text: string;
  readonly reply?: boolean;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const deadline = performance.now() + 5_000;
    function write() {
      const place = box.current;
      const field = place?.querySelector<HTMLElement>("[role=textbox]");
      const ready =
        field && (!reply || (field.closest("li") && field.contains(document.activeElement)));
      if (!ready) {
        if (performance.now() < deadline) frame = requestAnimationFrame(write);
        return;
      }
      field.focus();
      const data = new DataTransfer();
      data.setData("text/plain", text);
      field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    }
    if (reply) box.current?.querySelector<HTMLButtonElement>("li > button")?.click();
    frame = requestAnimationFrame(write);
    return () => cancelAnimationFrame(frame);
  }, [text, reply]);
  return <div ref={box}>{children}</div>;
}

/** Opens a tool of a comment with the keys, as a person does. */
export function WithOpenTool({
  commentId,
  tool,
  children,
}: {
  readonly commentId: string;
  readonly tool: "more" | "react";
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const reply = box.current?.querySelector(`[data-comment-id="${commentId}"]`);
    const button = reply?.querySelector<HTMLElement>(`[data-slot=task-comment-${tool}]`);
    button?.focus();
    if (tool === "react") button?.click();
    else button?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, [commentId, tool]);
  return <div ref={box}>{children}</div>;
}
