import { useEffect, useEffectEvent } from "react";

/** What uses every key itself. */
const FIELDS = 'input, textarea, select, [contenteditable="true"], [role="menu"]';
/** What Return and Space press. */
const CONTROLS = `${FIELDS}, button, a[href]`;

const PRESS: ReadonlySet<string> = new Set(["Enter", " "]);

/** The keys of a preview while no control inside it has the keyboard. True when a key did something. */
export function usePreviewKeys(onKey: (key: string) => boolean): void {
  const press = useEffectEvent(onKey);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (
        event.target instanceof Element &&
        event.target.closest(PRESS.has(event.key) ? CONTROLS : FIELDS)
      )
        return;
      if (press(event.key)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
