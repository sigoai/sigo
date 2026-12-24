import type { KeyboardEvent } from "react";

/** The key belongs to an input method: some report only key code 229 for the Enter that ends a composition. */
export function isComposingKey(event: KeyboardEvent<HTMLElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}
