import type { ConversationsClient } from "@sigo/conversations/client";
import { useAgentWorking } from "@sigo/conversations/headless";
import type { AgentState } from "@sigo/terminals/contract";
import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

test("an Inbox that is away does not end the agent's turn; leaving the terminal does", () => {
  const agentWorking = vi.fn();
  const client = { agentWorking } as unknown as ConversationsClient;
  const reference = { environmentId: "e", coreId: "c", terminalId: "t" };
  const hook = renderHook(
    ({ state }: { state: AgentState | null | undefined }) =>
      useAgentWorking(client, reference, state),
    { initialProps: { state: "in_progress" as AgentState | null | undefined } },
  );
  hook.rerender({ state: undefined });
  hook.rerender({ state: "needs_you" });
  expect(new Set(agentWorking.mock.calls.map(([, working]) => working))).toEqual(new Set([true]));
  hook.rerender({ state: "idle" });
  expect(agentWorking).toHaveBeenLastCalledWith(reference, false);
  hook.unmount();
  expect(agentWorking).toHaveBeenLastCalledWith(reference, undefined);
});
