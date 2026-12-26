import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { BotAnsweringSettings, BotGuarantees } from "./bot-answering-settings.tsx";

test("offers two levels, and says on the page what Sigo does not do", async () => {
  const onChange = vi.fn();
  const onOpenGuarantees = vi.fn();
  render(
    <BotAnsweringSettings
      botName="Iris"
      level="answer_for_me"
      onChange={onChange}
      onOpenGuarantees={onOpenGuarantees}
    />,
  );
  expect(
    screen.getByText(
      "Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "What Sigo guarantees" }));
  expect(onOpenGuarantees).toHaveBeenCalledOnce();

  fireEvent.keyDown(screen.getByRole("button", { name: "When an agent asks: Answer for me" }), {
    key: "Enter",
  });
  const levels = await screen.findAllByRole("menuitemradio");
  expect(levels).toHaveLength(2);
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Ask me everything/ }));
  expect(onChange).toHaveBeenCalledWith("ask_me_everything");
});

test("the guarantees name what Sigo cannot make sure", () => {
  render(<BotGuarantees botName="Iris" />);
  expect(screen.getByRole("region", { name: "Sigo cannot make sure" }).textContent).toContain(
    "What an agent does with access it already has.",
  );
  expect(screen.getByText("Only you answer a guardrail, at either level.")).toBeTruthy();
});
