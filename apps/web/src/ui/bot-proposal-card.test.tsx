import { newBotCard } from "@sigo/bots/testing";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { BotProposalCard } from "./bot-proposal-card.tsx";

const props = {
  proposal: { ...newBotCard.payload, outsideText: true },
  computer: "MacBook Pro",
  botName: "Iris",
  model: { name: "Codex", id: "codex" },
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
    "Codex",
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
