// Test helper for the Local Tasks part of the Bot conversation; never imported by production code.
import type { AttemptWait } from "@sigo/bots/contract";
import type { DelegatedAnswer, LocalTaskDecision, LocalTaskDecisions } from "@sigo/bots/headless";
import { vi } from "vitest";

/** Local Tasks that were read, with a `decide` that only records what the owner did. */
export function localTasksOf(
  decisions: readonly LocalTaskDecision[],
  answered: readonly DelegatedAnswer[] = [],
  waits: readonly AttemptWait[] = [],
): LocalTaskDecisions {
  const decide: Partial<LocalTaskDecisions["decide"]> = { mutate: vi.fn(), isPending: false };
  return {
    decisions,
    answered,
    waits,
    failed: false,
    retry: vi.fn(),
    change: ({ path }) => ({
      queryKey: ["change", path],
      queryFn: () => Promise.resolve({ patch: `+changed ${path}` }),
    }),
    decide: decide as LocalTaskDecisions["decide"],
  };
}
