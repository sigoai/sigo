import type { OwnerConversation } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { TellAboutTask } from "./tell-about-task.tsx";

/** A message about the Task that the computer has and whose model is at its limit. */
function heldByComputer() {
  const act = vi.fn(async () => "done");
  const said = {
    content: {
      activeTurn: null,
      items: [
        {
          kind: "user_message",
          id: "item_1",
          botId: "iris",
          conversationId: "task_talk",
          seq: 1,
          createdAt: 1,
          turnId: "turn_1",
          text: "Use the old port",
          source: { kind: "trusted_device" },
        },
      ],
    },
    outgoing: {
      messages: [],
      deliveryOf: vi.fn(),
      waiting: {
        list: [
          { id: "item_1", text: "Use the old port", for: { kind: "limit", codingPlan: "codex" } },
        ],
        hold: act,
        release: vi.fn(),
        change: act,
        cancel: act,
        restore: act,
        settle: vi.fn(),
        confirm: act,
      },
    },
    stop: { mutate: vi.fn(), isPending: false },
  } as unknown as OwnerConversation;
  return { said, cancel: act };
}

test("a message that the computer holds says what it waits for, and can be taken back", () => {
  const { said, cancel } = heldByComputer();
  const target = { environmentKey: "env", rpc: createFakeRpcClient(() => new Promise(() => {})) };
  const reach = { target, computerName: "Studio", online: true };
  render(<TellAboutTask bot={{ id: "iris", name: "Iris" }} reach={reach} said={said} />);
  expect(screen.getByText("Use the old port")).toBeVisible();
  expect(screen.getByText(/Codex/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledWith(["item_1"]);
});
