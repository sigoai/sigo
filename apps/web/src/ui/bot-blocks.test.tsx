import type { LocalTaskRow } from "@sigo/bots/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { LocalTaskRows } from "./bot-blocks.tsx";

test("a row says its Task and what is true of it, opens it, and the rest is one press away", () => {
  const onOpen = vi.fn();
  const tasks = Array.from({ length: 7 }, (_, at): LocalTaskRow => ({
    id: `t${at}`,
    title: `Task ${at}`,
    ...(at === 0 && { line: "Needs your answer", sign: "needs" as const }),
  }));
  render(<LocalTaskRows tasks={tasks} onOpen={onOpen} />);
  fireEvent.click(screen.getByRole("button", { name: "Task 0 Needs your answer" }));
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("t0");
  expect(screen.queryByRole("button", { name: "Task 6" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all 7" }));
  expect(screen.getByRole("button", { name: "Task 6" })).toBeVisible();
});
