import type { BotActionTarget } from "@sigo/bots/headless";
import {
  AgentPermissionMode,
  CannotLendReason,
  DaemonRpcError,
  LendProposalState,
  LocalTaskState,
  RequirementsGiving,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { Toaster } from "../../ui/index.ts";
import { BotChatComposer } from "./bot-chat-composer.tsx";
import { BotLendCards, useBotLend } from "./bot-lend-cards.tsx";
import { quietBottom } from "./testing/chat-bottom.ts";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const terminal = { coreId: "core", terminalId: "t1" };
const proposal = {
  id: "p1",
  botId: "iris",
  state: LendProposalState.OPEN,
  candidates: [
    {
      terminal,
      title: "Wrap-up",
      agentName: "Codex",
      directory: "/code/sigo",
      permissionMode: AgentPermissionMode.ASKS,
    },
  ],
  createdAt: 1_000,
};
const task = {
  id: "task",
  botId: "iris",
  title: "Finish it",
  description: "Close it.\n\n- [ ] Tests pass",
  checklist: ["Tests pass"],
  requirementsVersion: 2,
  state: LocalTaskState.WORKING,
  lent: {
    terminal,
    terminalTitle: "Wrap-up",
    inUse: true,
    lentAt: 1_000,
    giving: RequirementsGiving.WAITS_FOR_AGENT,
  },
};

function show(
  listed: { tasks?: object[]; lendProposals?: object[] },
  reply: (method: string) => object = () => ({}),
) {
  const sent: { method: string; input: object }[] = [];
  const rpc = createFakeRpcClient(({ method, input }) => {
    if (method === "ListLocalTasks") return { tasks: [], lendProposals: [], ...listed };
    sent.push({ method, input });
    return reply(method);
  });
  const computer = {
    target: { environmentKey: "mac", environmentId: "mac", rpc } as unknown as BotActionTarget,
    place: {
      environmentId: "mac",
      computer: "MacBook Pro",
      live: true,
      waitsFor: { kind: "computer" as const },
    },
  };
  /** The text of the conversation, and what is asked at its bottom. */
  function Conversation() {
    const lend = useBotLend(computer, { id: "iris", name: "Iris" });
    return (
      <>
        <BotLendCards {...computer} lend={lend} botName="Iris" />
        <BotChatComposer {...quietBottom} proposal={lend.proposal} />
      </>
    );
  }
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <Conversation />
    </QueryClientProvider>,
  );
  return { sent, listed };
}

test("a proposal lends only after a press, and the Task takes its place", async () => {
  const { sent, listed } = show({ lendProposals: [proposal] }, () => {
    listed.tasks = [task];
    listed.lendProposals = [{ ...proposal, state: LendProposalState.LENT, taskId: "task" }];
    return { task };
  });
  const lend = await screen.findByRole("button", { name: /^Lend\s*Wrap-up/ });
  expect(sent).toEqual([]);
  fireEvent.click(lend);
  expect(await screen.findByRole("region", { name: "Task: Finish it" })).toHaveTextContent(
    "The agent gets this when it next waits for a message.",
  );
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Lend\s*Wrap-up/ })).toBeNull());
  expect(sent).toMatchObject([
    { method: "LendTerminal", input: { proposalId: "p1", botId: "iris", terminal } },
  ]);
});

test("a terminal that ended keeps its row and says so", async () => {
  show({ lendProposals: [proposal] }, (method) => {
    if (method === "CheckLendable") return { reason: CannotLendReason.NO_AGENT };
    throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "cannot_lend", "No agent.");
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Lend\s*Wrap-up/ }));
  expect(await screen.findByText("Not lent. This terminal has ended.")).toBeInTheDocument();
});

test("a proposal that could not be dismissed says so and stays", async () => {
  show({ lendProposals: [proposal] }, () => {
    throw new Error("The link broke.");
  });
  render(<Toaster />);
  fireEvent.click(await screen.findByRole("button", { name: "None of these" }));
  expect(await screen.findByText(/did not confirm it.* dismiss again/u)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Lend\s*Wrap-up/ })).toBeInTheDocument();
});

test("an edit writes the checklist back into the description", async () => {
  const { sent } = show({ tasks: [task] }, () => ({ task }));
  const card = await screen.findByRole("region", { name: "Task: Finish it" });
  fireEvent.click(within(card).getByRole("button", { name: "Edit" }));
  fireEvent.change(within(card).getByRole("textbox", { name: "What to do" }), {
    target: { value: "Close all." },
  });
  fireEvent.click(within(card).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent).toMatchObject([
      {
        method: "EditLocalTask",
        input: { requirementsVersion: 2, description: "Close all.\n\n- [ ] Tests pass" },
      },
    ]),
  );
});

test("a Task without a loan is no card here", async () => {
  const { lent: _lent, ...plain } = task;
  show({ tasks: [plain, task] });
  await screen.findByRole("region", { name: "Task: Finish it" });
  expect(screen.getAllByRole("region")).toHaveLength(1);
});
