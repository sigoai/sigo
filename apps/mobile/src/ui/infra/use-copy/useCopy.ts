import * as Clipboard from "expo-clipboard";
// Copy to clipboard: writes to clipboard + timed "copied" state + error state.
// Copied state is keyed by value -- multiple copy targets on screen stay isolated, and tapping the same value again resets the timer.
import { useEffect, useState } from "react";

const COPIED_FLASH_MS = 1400;

interface CopiedFlash {
  readonly value: string;
  /** Incremented on repeated taps of the same value so the effect dependency triggers a timer restart. */
  readonly seq: number;
}

export interface CopyApi {
  readonly copy: (value: string) => void;
  readonly isCopied: (value: string) => boolean;
  /** Most recent value that failed to write; cleared on success. */
  readonly error: string | null;
}

export function useCopy(): CopyApi {
  const [flash, setFlash] = useState<CopiedFlash | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (flash === null) return;
    const timer = setTimeout(() => setFlash(null), COPIED_FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);

  function fail(value: string) {
    setFlash(null);
    setError(value);
  }

  return {
    copy: (value) => {
      setError(null);
      Clipboard.setStringAsync(value).then(
        (ok) => {
          if (ok) setFlash((prev) => ({ value, seq: (prev?.seq ?? 0) + 1 }));
          else fail(value);
        },
        () => fail(value),
      );
    },
    isCopied: (value) => flash?.value === value,
    error,
  };
}
