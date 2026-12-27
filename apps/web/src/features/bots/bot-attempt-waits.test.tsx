import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { BotAttemptWaits } from "./bot-attempt-waits.tsx";

const wait = { key: "t:a", taskTitle: "Fix the login page", state: "Held", until: "Clear it" };
const terminal = { coreId: "core", terminalId: "term" };

test("only a wait that the owner can end leads to its terminal, while that exists", () => {
  const open = vi.fn();
  const gone = { ...terminal, terminalId: "gone" };
  render(
    <BotAttemptWaits
      waits={[wait, { ...wait, key: "t:b", terminal }, { ...wait, key: "t:c", terminal: gone }]}
      hasTerminal={({ terminalId }) => terminalId === "term"}
      onOpenTerminal={open}
    />,
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
  expect(open).toHaveBeenCalledExactlyOnceWith(terminal);
});
