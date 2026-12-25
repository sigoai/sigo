import { signal, Storage } from "nsh";

const STORAGE_KEY = "sigo.ask-before-closing";

const asks = signal(true);

void Storage.getItem(STORAGE_KEY)
  .then((raw) => asks.set(raw !== "false"))
  .catch(() => {
    // It asks when nothing readable is stored.
  });

/** Whether closing an agent at work asks first. `Undo` is there either way (decision 0197). */
export function asksBeforeClosing(): boolean {
  return asks();
}

export function setAsksBeforeClosing(next: boolean): void {
  asks.set(next);
  void Storage.setItem(STORAGE_KEY, String(next)).catch(() => {
    // This run still follows the choice.
  });
}
