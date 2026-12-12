import { useEffect, useEffectEvent, useState } from "react";

/**
 * When the agent's input is read for a suggestion after the agent comes free: Claude Code drafts one some seconds after
 * a turn, or none at all (decision 0127).
 */
export const SUGGESTION_READS_MS: readonly number[] = [1000, 3000, 6000, 12_000, 24_000, 48_000];

/**
 * What the agent suggests sending next (decision 0127), while it is free and the conversation has not moved on since
 * (`turn`, the latest entry). Its input is read a few times after it comes free, until one shows; never while it works.
 */
export function useAgentSuggestion(
  read: (() => Promise<string | undefined>) | undefined,
  { free, turn }: { readonly free: boolean; readonly turn: string | undefined },
): string | undefined {
  const [found, setFound] = useState<{ readonly turn: string; readonly text: string }>();
  const ask = useEffectEvent(() => read?.());
  const readable = read !== undefined;
  useEffect(() => {
    if (!free || !readable || turn === undefined) return;
    let done = false;
    const timers = SUGGESTION_READS_MS.map((delay) =>
      setTimeout(() => {
        if (done) return;
        void ask()?.then(
          (text) => {
            if (done || !text) return;
            done = true;
            setFound({ turn, text });
          },
          // A read that fails is like one that finds nothing; the next one tries again.
          () => undefined,
        );
      }, delay),
    );
    return () => {
      done = true;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [free, readable, turn]);
  return free && found && found.turn === turn ? found.text : undefined;
}
