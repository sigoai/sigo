import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { TaskWorkPeek, type ShownTaskWork } from "./task-work-peek.tsx";

const work: ShownTaskWork = {
  title: "Fix Safari pay click",
  agentName: "Claude Code",
  taskId: "t1",
  attemptId: "a1",
  agent: "claude-code",
  endedAt: Date.now() - 12 * 60_000,
};

type Reply = Parameters<typeof createFakeRpcClient>[0];

function show(reply: Reply, offline = false) {
  const answer = vi.fn(reply);
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <TaskWorkPeek
        target={{ environmentKey: "local:env", rpc: createFakeRpcClient(answer) }}
        computer="Studio"
        offline={offline}
        work={work}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { answer, onClose };
}

const rows = [
  { id: "r1", kind: { case: "you", value: { text: "Fix the pay button" } } },
  { id: "r2", kind: { case: "steps", value: { line: "Ran 2 commands" } }, opens: true },
  { id: "r3", kind: { case: "reply", value: { text: "It opens in the click now." } } },
];

test("shows what the agent did, opens a step, and has no field to write in", async () => {
  const { answer, onClose } = show(({ input }) =>
    (input as { id?: string }).id
      ? { detail: { lines: [{ text: "412 passed" }] } }
      : { rows, older: false },
  );
  expect(await screen.findByText("It opens in the click now.")).toBeVisible();
  expect(screen.getByText("Finished 12m ago")).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Ran 2 commands/ }));
  expect(await screen.findByText("412 passed")).toBeVisible();
  expect(answer).toHaveBeenLastCalledWith(
    expect.objectContaining({ input: { taskId: "t1", attemptId: "a1", id: "r2" } }),
  );
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

test("says when the computer has it no more, which trying again cannot change", async () => {
  show(() => {
    throw new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.NOT_FOUND, "gone");
  });
  expect(await screen.findByText("The details are no longer on Studio")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a computer that does not answer can be asked again", async () => {
  let fails = true;
  show(() => {
    if (fails) throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "no answer");
    return { rows, older: false };
  });
  const again = await screen.findByRole("button", { name: "Try again" });
  fails = false;
  fireEvent.click(again);
  expect(await screen.findByText("It opens in the click now.")).toBeVisible();
});

test("asks nothing of a computer that is offline", () => {
  const { answer } = show(() => ({ rows, older: false }), true);
  expect(screen.getByText("Studio is offline")).toBeVisible();
  expect(answer).not.toHaveBeenCalled();
});
