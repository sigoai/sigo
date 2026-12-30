import { useEffect, useState } from "react";

/** Faster than this, a skeleton would only flash. */
export const SKELETON_AFTER_MS = 300;

/** Whether `ms` have passed since `key` came; another key waits again, and undefined waits for nothing. */
export function useAfter(ms: number, key: string | undefined): boolean {
  const [passed, setPassed] = useState<string>();
  useEffect(() => {
    if (key === undefined) return undefined;
    const timer = setTimeout(() => setPassed(key), ms);
    return () => {
      clearTimeout(timer);
      setPassed(undefined);
    };
  }, [ms, key]);
  return key !== undefined && passed === key;
}
