// A terminal opened in Chat for one visit, whatever view the person keeps for it: `Open chat` on a request, or a result
// that needs a change. Kept in memory until the page closes.
import { createStore } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import { terminalViewKey } from "./storage/preferences-storage.ts";

export const chatVisits = createStore<Readonly<Record<string, true>>>(() => ({}));

export function visitChat(reference: TerminalReference): void {
  chatVisits.setState({ [terminalViewKey(reference)]: true });
}

export function closeChatVisit(key: string): void {
  if (!chatVisits.getState()[key]) return;
  chatVisits.setState(
    Object.fromEntries(Object.entries(chatVisits.getState()).filter(([other]) => other !== key)),
    true,
  );
}
