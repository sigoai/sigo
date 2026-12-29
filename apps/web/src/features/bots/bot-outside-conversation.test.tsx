import { SkippedBotAttachmentReason } from "@sigo/daemon-protocol";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, test, vi } from "vitest";

import { HomePanel } from "./testing/home-panel.tsx";
import { homeTasks } from "./testing/home-tasks.ts";
import { iris } from "./testing/iris.ts";

const show = (
  tasks: ReturnType<typeof homeTasks>,
  extra: Partial<ComponentProps<typeof HomePanel>>,
) => render(<HomePanel first={{ page: "outsideList" }} {...extra} tasks={tasks} />);

describe("Outside conversations in Bot home", () => {
  test("opens one Outside conversation and stops only its turn", async () => {
    const outside = {
      id: "group_1",
      title: "The payout export times out",
      sourceLabel: "#eng (Telegram)",
      lastActivityAt: 5000,
      working: true,
      ended: false,
    };
    const reply = vi.fn(({ method }: { method: string }) => {
      if (method === "StopBotTurn") return { status: "stopped" };
      return {
        items: [
          {
            kind: "user_message",
            id: "item_1",
            botId: iris.id,
            conversationId: outside.id,
            seq: 1,
            createdAt: 5000,
            payloadJson: JSON.stringify({
              speaker: "Mei",
              turnId: "turn_1",
              text: "What happened?",
              source: { kind: "untrusted", label: "#eng" },
            }),
            attachments: [
              {
                id: "att_1",
                name: "payouts.csv",
                mediaType: "text/csv",
                size: 2048,
                kind: { case: "file", value: {} },
                bytes: { case: "kept", value: {} },
              },
            ],
            skippedAttachments: [
              { name: "talk.ogg", reason: SkippedBotAttachmentReason.NOT_ACCEPTED },
            ],
          },
        ],
        activeTurnJson: JSON.stringify({
          conversationId: outside.id,
          turnId: "turn_1",
          startedAt: 5000,
          parts: [],
        }),
        compactedThroughSeq: 0,
      };
    });
    show(homeTasks([], reply), { outsideConversations: [outside] });
    fireEvent.click(screen.getByRole("button", { name: /The payout export times out/ }));
    const transcript = await screen.findByRole("region", {
      name: "Conversation in #eng (Telegram)",
    });
    expect(within(transcript).getByText("Mei")).toBeVisible();
    expect(within(transcript).getByText("What happened?")).toBeVisible();
    expect(
      within(transcript).getByRole("button", { name: "Save payouts.csv, 2 KB" }),
    ).toBeEnabled();
    expect(transcript).toHaveTextContent(
      "talk.ogg was not added. Iris does not take voice messages.",
    );
    expect(transcript.querySelector("input, textarea, [contenteditable]")).toBeNull();
    fireEvent.click(within(transcript).getByRole("button", { name: "Stop Iris" }));
    await waitFor(() =>
      expect(reply).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "StopBotTurn",
          input: { botId: iris.id, conversationId: outside.id, turnId: "turn_1" },
        }),
      ),
    );
  });

  test("the saved Outside list and its recent window open offline without contacting the computer", () => {
    const outside = {
      id: "group_1",
      title: "Export",
      sourceLabel: "#eng (Telegram)",
      lastActivityAt: 5000,
      working: false,
      ended: false,
    };
    const reply = vi.fn();
    const tasks = homeTasks([], reply);
    show(
      { ...tasks, place: { ...tasks.place, live: false } },
      {
        outsideConversations: [outside],
        savedOutside: [
          {
            ...outside,
            compactedThroughSeq: 0,
            items: [
              {
                kind: "user_message",
                id: "item_1",
                speaker: "Mei",
                botId: iris.id,
                conversationId: outside.id,
                seq: 3,
                createdAt: 5000,
                text: "This is saved",
                turnId: "turn_1",
                source: { kind: "untrusted", label: "#eng" },
              },
            ],
          },
        ],
      },
    );
    fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    const transcript = screen.getByRole("region", { name: "Conversation in #eng (Telegram)" });
    expect(within(transcript).getByText("This is saved")).toBeVisible();
    expect(within(transcript).getByText("Computer offline")).toBeVisible();
    expect(within(transcript).queryByRole("button")).toBeNull();
    expect(reply).not.toHaveBeenCalled();
  });

  test("starts fresh only after confirming, and keeps the messages above the marker", async () => {
    const outside = {
      id: "group_1",
      title: "Export",
      sourceLabel: "#eng (Telegram)",
      lastActivityAt: 5000,
      working: false,
      ended: false,
    };
    const base = { botId: iris.id, conversationId: outside.id, createdAt: 5000 };
    let reset = false;
    const reply = vi.fn(({ method }: { method: string }) => {
      if (method === "StartCleanBotContext") {
        reset = true;
        return {};
      }
      return {
        items: [
          {
            ...base,
            kind: "user_message",
            id: "item_1",
            seq: 1,
            payloadJson: JSON.stringify({
              speaker: "Mei",
              turnId: "turn_1",
              text: "Earlier",
              source: { kind: "untrusted", label: "#eng" },
            }),
          },
          ...(reset
            ? [
                {
                  ...base,
                  kind: "system_notice",
                  id: "item_2",
                  seq: 2,
                  payloadJson: JSON.stringify({
                    code: "context_reset",
                    text: "The Bot starts fresh here.",
                  }),
                },
              ]
            : []),
        ],
        activeTurnJson: "",
        compactedThroughSeq: reset ? 1 : 0,
      };
    });
    show(homeTasks([], reply), { outsideConversations: [outside] });
    fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Start fresh in this conversation" }),
    );
    expect(reset).toBe(false);
    expect(
      screen.getByRole("alertdialog", { name: "Start fresh in this conversation?" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
    expect(await screen.findByText("The Bot starts fresh here.")).toBeVisible();
    expect(screen.getByText("Earlier")).toBeVisible();
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "StartCleanBotContext",
        input: { botId: iris.id, conversationId: outside.id },
      }),
    );
    expect(screen.queryByRole("button", { name: "Start fresh in this conversation" })).toBeNull();
  });
});
