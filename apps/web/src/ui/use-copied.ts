import { useEffect, useState } from "react";

/** How long a copy control keeps its check (decision 0146). */
export const COPIED_MS = 1500;

/** A copy action: resolves `false` when nothing reached the clipboard (the caller reports why). */
export type CopyAction = () => Promise<boolean> | boolean;

/**
 * A copy control's feedback (decision 0146): `copy` runs the action and, once it succeeds, `copied` stays true for
 * 1.5s so the control can swap its icon for a check instead of raising a toast.
 */
export function useCopied(): readonly [boolean, (action: CopyAction) => void] {
  const [copiedAt, setCopiedAt] = useState<number | undefined>();
  useEffect(() => {
    if (copiedAt === undefined) return;
    const timer = setTimeout(() => setCopiedAt(undefined), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copiedAt]);
  function copy(action: CopyAction) {
    void Promise.resolve(action()).then((ok) => {
      if (ok) setCopiedAt(Date.now());
    });
  }
  return [copiedAt !== undefined, copy];
}
