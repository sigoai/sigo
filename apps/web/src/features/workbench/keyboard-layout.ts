import {
  desktopLayoutCharacter,
  macosMetaAltLetter,
  macosShiftBracket,
  type DesktopPlatform,
} from "@sigo/keymap";
import { createStore } from "@sigo/state";

function keyboardLayoutSource() {
  const keyboard: unknown = Reflect.get(navigator, "keyboard");
  if (
    !keyboard ||
    typeof keyboard !== "object" ||
    !("getLayoutMap" in keyboard) ||
    typeof keyboard.getLayoutMap !== "function"
  )
    return undefined;
  const read = keyboard.getLayoutMap;
  return {
    changes: keyboard instanceof EventTarget ? keyboard : undefined,
    async read(): Promise<ReadonlyMap<string, string> | undefined> {
      const map: unknown = await Reflect.apply(read, keyboard, []);
      if (
        !map ||
        typeof map !== "object" ||
        !("entries" in map) ||
        typeof map.entries !== "function"
      )
        return;
      const entries: unknown = Array.from(Reflect.apply(map.entries, map, []));
      if (!Array.isArray(entries) || entries.length > 256) return;
      const layout = new Map<string, string>();
      for (const entry of entries) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string" || typeof entry[1] !== "string")
          return;
        layout.set(entry[0], entry[1]);
      }
      return layout;
    },
  };
}

type Layout = ReadonlyMap<string, string> | undefined;
const keyboardLayout = createStore<{ current: Layout; pending: boolean }>(
  () => ({ current: undefined, pending: false }),
  { register: true },
);
let stopWatching: (() => void) | undefined;
let subscribers = 0;

export function getKeyboardLayout(): Layout {
  return keyboardLayout.getState().current;
}

export function isKeyboardLayoutPending(): boolean {
  return keyboardLayout.getState().pending;
}

/** Keep only one layout listener per page; clean up when the last subscriber leaves. */
export function subscribeKeyboardLayout(listener: () => void): () => void {
  const unsubscribe = keyboardLayout.subscribe(listener);
  subscribers += 1;
  if (!stopWatching) {
    const source = keyboardLayoutSource();
    let disposed = false;
    let request = 0;
    let reading = false;
    // Start, focus and layoutchange invalidate the layout until their read settles.
    // A periodic check keeps the confirmed layout usable until its result arrives.
    const refresh = (invalidate: boolean) => {
      const generation = ++request;
      reading = source !== undefined;
      if (invalidate) {
        keyboardLayout.setState({ current: undefined, pending: reading });
      }
      void source?.read().then(
        (next) => {
          if (!disposed && request === generation) {
            reading = false;
            keyboardLayout.setState({ current: next, pending: false });
          }
        },
        () => {
          if (!disposed && request === generation) {
            reading = false;
            keyboardLayout.setState({ current: undefined, pending: false });
          }
        },
      );
    };
    const changed = () => refresh(true);
    const timer = source
      ? window.setInterval(() => {
          if (!reading && document.hasFocus() && !document.hidden) refresh(false);
        }, 1000)
      : undefined;
    source?.changes?.addEventListener("layoutchange", changed);
    window.addEventListener("focus", changed);
    refresh(true);
    stopWatching = () => {
      disposed = true;
      window.clearInterval(timer);
      source?.changes?.removeEventListener("layoutchange", changed);
      window.removeEventListener("focus", changed);
      keyboardLayout.setState({ current: undefined, pending: false });
    };
  }
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    unsubscribe();
    subscribers -= 1;
    if (subscribers === 0) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

/** Confirm a desktop default character key using the delivered key and current layout. */
export function semanticCharacter(
  layout: Layout,
  event: KeyboardEvent,
  platform?: DesktopPlatform,
) {
  const mapped = layout?.get(event.code);
  const base = mapped === undefined ? undefined : desktopLayoutCharacter(mapped);
  const delivered = desktopLayoutCharacter(event.key);
  if (base === undefined || delivered === undefined) return undefined;
  const metaAltLetter = platform === "macos" ? macosMetaAltLetter(base, event) : undefined;
  if (metaAltLetter) return metaAltLetter;
  if (/^\p{Letter}$/u.test(base) || /^\p{Letter}$/u.test(delivered))
    return base === delivered ? base : undefined;
  const bracket = platform === "macos" ? macosShiftBracket(base, event) : undefined;
  if (bracket) return bracket;
  return event.shiftKey ? delivered : base === delivered ? base : undefined;
}
