import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { TaskResultMessage } from "./task-result-message.tsx";

test("a result reads like a message of the Bot, and its name leads to the Task", async () => {
  const onOpenTask = vi.fn();
  render(
    <TaskResultMessage
      item={{
        kind: "task_result",
        id: "r",
        botId: "iris",
        conversationId: "iris",
        seq: 4,
        taskId: "t1",
        title: "Check the CI of main",
        revision: 1,
        text: "The CI of `main` is **red**.",
        createdAt: 1,
      }}
      onOpenTask={onOpenTask}
    />,
  );
  expect(await screen.findByText("red")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Check the CI of main" }));
  expect(onOpenTask).toHaveBeenCalledWith("t1");
});
