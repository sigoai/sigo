// Test helper for the Local Tasks part of the Bot conversation; never imported by production code.
import type { LocalTaskDecision, LocalTaskDecisions } from "@sigo/bots/headless";
import { vi } from "vitest";

/** Local Tasks that were read, with a `decide` that only records what the owner did. */
export function localTasksOf(decisions: readonly LocalTaskDecision[]): LocalTaskDecisions {
  const decide: Partial<LocalTaskDecisions["decide"]> = { mutate: vi.fn(), isPending: false };
  return {
    decisions,
    failed: false,
    retry: vi.fn(),
    decide: decide as LocalTaskDecisions["decide"],
  };
}
