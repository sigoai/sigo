import { useEffect, useRef, useState } from "react";

import { followComputerUpdate, type ComputerUpdateProgress } from "../client.ts";

/**
 * Runs an update of a computer that is too old for this app. Leaving the page only stops watching: the
 * computer goes on, and asking again joins the same update.
 */
export function useComputerUpdate(
  request: (signal: AbortSignal) => AsyncIterable<ComputerUpdateProgress>,
): { readonly progress: ComputerUpdateProgress | undefined; readonly start: () => void } {
  const [progress, setProgress] = useState<ComputerUpdateProgress>();
  const following = useRef<AbortController>(undefined);
  useEffect(() => () => following.current?.abort(), []);
  return {
    progress,
    start() {
      following.current?.abort();
      const lifetime = new AbortController();
      following.current = lifetime;
      void followComputerUpdate(request, lifetime.signal, setProgress);
    },
  };
}
