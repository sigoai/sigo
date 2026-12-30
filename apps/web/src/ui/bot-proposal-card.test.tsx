import { newBotCard } from "@sigo/bots/testing";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { BotProposalCard } from "./bot-proposal-card.tsx";

const props = {
  proposal: { ...newBotCard.payload, outsideText: true },
  computer: "MacBook Pro",
  botName: "Iris",
  plans: [
    {
      codingPlan: "claude-code",
      displayName: "Claude Code",
      readiness: { state: "ready", fix: null, checkedAt: 1 },
    },
    {
      codingPlan: "codex",
      displayName: "Codex",
      readiness: { state: "ready", fix: null, checkedAt: 1 },
    },
    {
      codingPlan: "antigravity",
      displayName: "Antigravity",
      readiness: { state: "not_found", fix: null, checkedAt: 1 },
    },
  ] as const,
  offline: false,
  pending: false,
};

test("an owner can see every proposed grant, the start and the whole job", () => {
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-480);
  const onAnswer = vi.fn();
  render(<BotProposalCard {...props} onAnswer={onAnswer} />);
  const card = screen.getByRole("region", { name: "Create Nova?" });
  for (const text of [
    "Weekdays at 17:00",
    "GitHub",
    "Read only",
    "PR acceptance",
    "Claude Code",
    "MacBook Pro",
    "Its job",
    "Iris had read text from outside Sigo",
  ]) {
    expect(card.textContent).toContain(text);
  }
  vi.restoreAllMocks();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(onAnswer).toHaveBeenCalledWith({ decision: "not_now" });
});

test("offline and in-flight proposals cannot be answered", () => {
  const onAnswer = vi.fn();
  const { rerender } = render(<BotProposalCard {...props} offline onAnswer={onAnswer} />);
  expect(screen.getByRole("status").textContent).toContain("Computer offline");
  const card = screen.getByRole("region");
  fireEvent.keyDown(card, { key: "Enter", metaKey: true });
  rerender(<BotProposalCard {...props} pending onAnswer={onAnswer} />);
  expect(screen.getByRole("button", { name: /Creating/ })).toHaveProperty("disabled", true);
  fireEvent.keyDown(card, { key: "Enter", metaKey: true });
  expect(onAnswer).not.toHaveBeenCalled();
});

test("the keyboard can override a named plan and a disappearing choice never switches plans", async () => {
  const user = userEvent.setup();
  const onAnswer = vi.fn();
  const proposal = { ...props.proposal, modelId: "codex" };
  const { rerender } = render(
    <BotProposalCard {...props} proposal={proposal} onAnswer={onAnswer} />,
  );
  const model = screen.getByRole("button", { name: "Model: Codex" });
  model.focus();
  await user.keyboard("{Enter}");
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
  await user.keyboard("{Home}{Enter}");
  expect(screen.getByRole("button", { name: "Model: Claude Code" })).toBe(model);
  rerender(
    <BotProposalCard
      {...props}
      plans={props.plans.slice(1)}
      proposal={proposal}
      onAnswer={onAnswer}
    />,
  );
  expect(screen.getByRole("button", { name: "Model: Claude Code unavailable" })).toBe(model);
  await user.click(screen.getByRole("button", { name: /^Create/ }));
  expect(onAnswer).toHaveBeenCalledWith({ decision: "create", modelId: "claude-code" });
});

test("the approval names the exact repository, polling interval and rearm condition", () => {
  const proposal = {
    ...props.proposal,
    start: {
      kind: "routine",
      label: "repo dirty_files > 8",
      trigger: {
        kind: "condition",
        source: { sourceKind: "repository", repoPath: "/work/payments", metric: "dirty_files" },
        operator: "gt",
        threshold: 8,
        rearmThreshold: 0,
        pollIntervalMs: 300500,
      },
    },
  } as const;
  render(<BotProposalCard {...props} proposal={proposal} onAnswer={vi.fn()} />);
  const card = screen.getByRole("region");
  expect(card).toHaveTextContent("/work/payments");
  expect(card).toHaveTextContent("Every 300.5 seconds");
  expect(card).toHaveTextContent("Rearms at <= 0");
});
