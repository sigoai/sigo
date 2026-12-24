/** Gives the keyboard back to the Files list. `false` when the list is gone. */
export type ListKeyboard = () => boolean;

let holder: ListKeyboard | null = null;

/** The Files list says when it gets the keyboard, and `null` when it loses it. */
export function setListKeyboard(next: ListKeyboard | null): void {
  holder = next;
}

/** The list that has the keyboard now. File Peek asks before it takes the keyboard. */
export function listKeyboard(): ListKeyboard | null {
  return holder;
}
