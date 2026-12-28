import type { BotGuardrailRule } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { BotAsksPage, BotLimitsPage } from "./bot-answering-settings.tsx";

const rule = (id: string, label: string, enabled: boolean) =>
  ({ id, label, enabled }) as BotGuardrailRule;

test("offers two levels, and says on the page what Sigo does not do", () => {
  const onChange = vi.fn();
  const onOpenLimits = vi.fn();
  render(
    <BotAsksPage
      botName="Iris"
      level="answer_for_me"
      guardrails={[
        rule("merge_main", "Merge to main", true),
        rule("send_mail", "Send mail to customers", false),
      ]}
      onChange={onChange}
      onOpenLimits={onOpenLimits}
      onBack={vi.fn()}
    />,
  );
  // The sentence of ADR-0104 stands where the choice is made.
  expect(
    screen.getByText(
      "Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.",
    ),
  ).toBeTruthy();
  // Only what is asked in any case is named.
  expect(screen.getByRole("region", { name: "Always asks you about" })).toHaveTextContent(
    /Merge to main/,
  );
  expect(screen.queryByText(/Send mail/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /What Sigo/ }));
  expect(onOpenLimits).toHaveBeenCalledOnce();

  const levels = screen.getAllByRole("radio");
  expect(levels).toHaveLength(2);
  expect(levels[0]).toBeChecked();
  fireEvent.click(levels[1]!);
  expect(onChange).toHaveBeenCalledExactlyOnceWith("ask_everything");
});

test("the limits name what Sigo cannot make sure", () => {
  render(<BotLimitsPage botName="Iris" onBack={vi.fn()} />);
  expect(
    screen.getByRole("region", { name: "What Sigo cannot make sure of" }).textContent,
  ).toContain("What an agent does with access it already has.");
  expect(screen.getByText("Only you answer a guardrail, at either level.")).toBeTruthy();
});
