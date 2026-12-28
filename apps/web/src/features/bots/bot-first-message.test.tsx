import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { BotFirstPage } from "./bot-first-message.tsx";

test("an idea is picked by its own words, and nothing else is asked for", () => {
  const onPick = vi.fn();
  render(<BotFirstPage bot={{ name: "Iris", avatar: { seed: 1, tone: 1 } }} onPick={onPick} />);
  expect(screen.getByRole("heading", { name: "What should Iris do?" })).toBeTruthy();
  const idea = screen.getByRole("button", { name: "Watch Sentry and fix new errors" });
  fireEvent.click(idea);
  expect(onPick).toHaveBeenCalledExactlyOnceWith("Watch Sentry and fix new errors");
});
