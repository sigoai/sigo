import { useEffect, useRef, type ReactNode } from "react";

/** Shows a card after a press inside it, and with `text` typed in its field. */
export function Pressed({
  button,
  text,
  children,
}: {
  readonly button: string;
  readonly text?: string | undefined;
  readonly children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const buttons = [...(root.current?.querySelectorAll("button") ?? [])];
    buttons.find(({ textContent }) => textContent === button)?.click();
    if (text === undefined) return;
    const frame = requestAnimationFrame(() => {
      const field = root.current?.querySelector("textarea");
      if (!field) return;
      // React listens for the event, and reads the value past its own setter.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        field,
        text,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return () => cancelAnimationFrame(frame);
  }, [button, text]);
  return (
    <div ref={root} className="w-full">
      {children}
    </div>
  );
}
