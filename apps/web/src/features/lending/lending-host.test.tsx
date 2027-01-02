import {
  AgentPermissionMode,
  CannotLendReason,
  DaemonRpcError,
  LocalTaskState,
  RequirementsGiving,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { Toaster } from "../../ui/index.ts";
import type { AccountInbox } from "../inbox/account-inbox.ts";
import { useLoanAction } from "./lending-context.ts";
import { ShellInbox } from "./lending-host.tsx";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

const entry: InboxEntry = {
  reference: { environmentId: "mac", coreId: "core", terminalId: "t1" },
  createdAt: 1,
  group: "active",
  state: "in_progress",
  title: "Wrap-up",
  agent: "claude",
  kind: null,
  message: null,
  progress: null,
  since: 1,
  turn: 1,
  parent: null,
  cwd: "/code/sigo",
  request: null,
  mark: { read: true, snoozedUntil: null, remindedAt: null, muted: false },
};
const loan = {
  botId: "iris",
  botName: "Iris",
  avatar: { seed: 5, tone: 2 },
  answering: false,
} as const;
const lendable = {
  agentName: "Claude Code",
  permissionMode: AgentPermissionMode.DOES_NOT_ASK,
  bots: [{ botId: "iris", name: "Iris", avatar: { seed: 5, tone: 2 }, modelReady: true }],
};
const lentTask = {
  task: {
    id: "task",
    botId: "iris",
    title: "Wrap-up",
    requirementsVersion: 1,
    state: LocalTaskState.WORKING,
    lent: {
      terminal: { coreId: "core", terminalId: "t1" },
      inUse: true,
      giving: RequirementsGiving.DRAFTING,
    },
  },
};

type Reply = (method: string, input: Record<string, unknown>) => object;

function Menu({ shown }: { readonly shown: InboxEntry }) {
  const action = useLoanAction(shown);
  return action ? <button onClick={action.run}>{action.label}</button> : <p>No agent</p>;
}

function show(reply: Reply, { shown = entry, online = true } = {}) {
  const sent: { method: string; input: Record<string, unknown> }[] = [];
  const rpc = createFakeRpcClient(({ method, input }) => {
    sent.push({ method, input: input });
    return reply(method, input);
  });
  const inbox = {
    devices: [],
    inboxes: [
      {
        computer: { id: "mac", name: "MacBook Pro", online, lastSeenAt: null },
        inbox: { entries: [shown], fallback: null },
        connected: online,
        refused: undefined,
      },
    ],
    clientFor: () => ({ target: { service: "test", environmentId: "mac" }, rpc }),
  } as unknown as AccountInbox;
  const onNewBot = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ShellInbox inbox={inbox} onNewBot={onNewBot}>
        <Menu shown={shown} />
      </ShellInbox>
      <Toaster />
    </QueryClientProvider>,
  );
  return { sent, onNewBot };
}

/** The button once the computer has answered; it is off until then. */
async function lendButton() {
  await screen.findByRole("note");
  return screen.getByRole("button", { name: "Lend" });
}

const of = (sent: { method: string; input: Record<string, unknown> }[], method: string) =>
  sent.filter((call) => call.method === method).map(({ input }) => input);

beforeEach(() => navigate.mockClear());

test("nothing is lent before the button of the dialog, and one click counts once", async () => {
  let answers = 0;
  const { sent } = show((method) => {
    if (method === "CheckLendable") return lendable;
    answers += 1;
    if (answers === 1) throw new Error("The link broke.");
    return lentTask;
  });
  fireEvent.click(screen.getByRole("button", { name: "Lend to a Bot…" }));
  const button = await lendButton();
  expect(screen.getByRole("dialog", { name: "Lend Wrap-up?" })).toHaveTextContent(
    "Iris answers this agent for you. The agent keeps your access; Sigo does not sandbox it.",
  );
  expect(screen.getByRole("note")).toHaveTextContent("guardrails will not see what it does");
  expect(of(sent, "LendTerminal")).toEqual([]);

  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Iris looks after Wrap-up now")).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
  const [first, second] = of(sent, "LendTerminal");
  expect(first).toMatchObject({ botId: "iris", terminal: { coreId: "core", terminalId: "t1" } });
  expect(second?.["operationId"]).toBe(first?.["operationId"]);

  fireEvent.click(screen.getByRole("button", { name: "Open conversation" }));
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId: "mac", botId: "iris" } }),
  );
});

test("a refusal asks the computer again and shows why", async () => {
  let checks = 0;
  const { onNewBot } = show((method) => {
    if (method === "CheckLendable") {
      checks += 1;
      return checks === 1 ? lendable : { ...lendable, reason: CannotLendReason.NO_BOT_HERE };
    }
    throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "cannot_lend", "No Bot.");
  });
  fireEvent.click(screen.getByRole("button", { name: "Lend to a Bot…" }));
  fireEvent.click(await lendButton());
  fireEvent.click(await screen.findByRole("button", { name: "New Bot…" }));
  expect(onNewBot).toHaveBeenCalledWith("mac");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a refusal without a reason says that nothing was lent", async () => {
  show((method) => {
    if (method === "CheckLendable") return lendable;
    throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "cannot_lend", "Changed.");
  });
  fireEvent.click(screen.getByRole("button", { name: "Lend to a Bot…" }));
  fireEvent.click(await lendButton());
  await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "Not lent. Look at the terminal and try again.",
  );
});

test("an offline computer is not asked, and the dialog says when it can be", async () => {
  const { sent } = show(() => lendable, { online: false });
  fireEvent.click(screen.getByRole("button", { name: "Lend to a Bot…" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Computer offline. You can lend this terminal when MacBook Pro is back.",
  );
  expect(screen.getByRole("button", { name: "Lend" })).toHaveAttribute("aria-disabled", "true");
  expect(sent).toEqual([]);
});

test("a Lent terminal is taken back without a question", async () => {
  const { sent } = show(() => ({}), { shown: { ...entry, loan } });
  fireEvent.click(screen.getByRole("button", { name: "Take back" }));
  expect(
    await screen.findByText("You took back Wrap-up. Iris no longer types there."),
  ).toBeInTheDocument();
  expect(of(sent, "TakeBackTerminal")).toEqual([
    expect.objectContaining({ terminal: { coreId: "core", terminalId: "t1" } }),
  ]);
});

test("a terminal without an agent offers nothing", async () => {
  show(() => lendable, { shown: { ...entry, agent: null } });
  await waitFor(() => expect(screen.getByText("No agent")).toBeInTheDocument());
});
