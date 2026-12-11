import { BOT_CONVERSATION_STARTERS, DEFAULT_GUARDRAILS_SUMMARY } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { BotFirstMessagePrompts } from "./bot-first-message.tsx";

describe("BotFirstMessagePrompts (DeskBotNew firstMessage)", () => {
  test("renders the three canonical starters inside role=group aria-label=Starters and sends clicked starter", () => {
    const onSelectStarter = vi.fn();
    const onViewGuardrails = vi.fn();

    render(
      <BotFirstMessagePrompts
        onSelectStarter={onSelectStarter}
        onViewGuardrails={onViewGuardrails}
      />,
    );

    const group = screen.getByRole("group", { name: "Starters" });
    expect(group).toBeTruthy();

    for (const starter of BOT_CONVERSATION_STARTERS) {
      expect(screen.getByRole("button", { name: starter })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("button", { name: BOT_CONVERSATION_STARTERS[1]! }));
    expect(onSelectStarter).toHaveBeenCalledTimes(1);
    expect(onSelectStarter).toHaveBeenCalledWith("Watch Sentry and fix new errors on a branch");

    expect(screen.getByText(DEFAULT_GUARDRAILS_SUMMARY)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(onViewGuardrails).toHaveBeenCalledTimes(1);
  });

  test("disables starter buttons when disabled is true while keeping View guardrails interactive", () => {
    const onSelectStarter = vi.fn();
    const onViewGuardrails = vi.fn();

    render(
      <BotFirstMessagePrompts
        disabled
        onSelectStarter={onSelectStarter}
        onViewGuardrails={onViewGuardrails}
      />,
    );

    const firstStarter = screen.getByRole("button", { name: BOT_CONVERSATION_STARTERS[0]! });
    expect((firstStarter as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(firstStarter);
    expect(onSelectStarter).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "View" }));
    expect(onViewGuardrails).toHaveBeenCalledTimes(1);
  });
});
