import { useState } from "react";

import { SheetSession, type SheetController, type SheetOutcome } from "./sheetSession.ts";

/** Create a feature-owned sheet controller (passed to `<Sheet controller>` in the same component); lifetime follows the calling component. */
export function useSheet<T = void>(): SheetController<T> {
  const [session] = useState(() => new SheetSession<T>());
  return session.controller;
}

/** Sheet with a subject: the body renders `subject`, and `present(subject)` presents it. */
export interface SubjectSheet<S, T> {
  readonly controller: SheetController<T>;
  /** Current or most recently presented subject; `null` if never presented. */
  readonly subject: S | null;
  /**
   * Present `subject`. The subject is committed only when this request is accepted and about to present;
   * new requests while the sheet is open are `declined` so visible content is not swapped mid-view.
   * Requests made while dismissing queue up and update the subject only when the next presentation starts.
   */
  readonly present: (subject: S) => Promise<SheetOutcome<T>>;
}

export function useSheetWith<S, T = void>(): SubjectSheet<S, T> {
  const [session] = useState(() => new SheetSession<T>());
  const [subject, setSubject] = useState<S | null>(null);
  // Stable command handle so callers can include present in effect dependencies.
  const [present] = useState(() => (next: S) => session.request(() => setSubject(() => next)));
  return { controller: session.controller, subject, present };
}
