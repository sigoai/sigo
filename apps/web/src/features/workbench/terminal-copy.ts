import { toast } from "../../ui/index.ts";

/** Cmd+C on macOS. Elsewhere Ctrl+C belongs to the program, so Shift is added. */
export function isCopyChord(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">,
  mac: boolean,
): boolean {
  const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
  if (key.toLowerCase() !== "c" || altKey) return false;
  return mac ? metaKey && !ctrlKey && !shiftKey : ctrlKey && shiftKey && !metaKey;
}

/**
 * Copies text that is still being read. The browser allows it only during the key press, so the
 * clipboard gets the promise at once.
 */
export function copyText(text: Promise<string>): void {
  const type = "text/plain";
  const blob = text.then((value) => new Blob([value], { type }));
  void navigator.clipboard
    .write([new ClipboardItem({ [type]: blob })])
    .catch(() => toast.error("The text was not copied. Allow clipboard access and copy again."));
}

/** Browsers refuse a page that is not in front; nobody pressed a key, so nobody is told. */
export function writeProgramCopy(text: string): void {
  if (document.hasFocus()) void navigator.clipboard.writeText(text).catch(() => undefined);
}
