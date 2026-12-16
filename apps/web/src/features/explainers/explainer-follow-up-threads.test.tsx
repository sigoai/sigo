import type { FollowUp } from "@sigo/explainers/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { computerOptionLabel } from "./explainer-discussion.tsx";
import { FollowUpThreads } from "./explainer-follow-up-threads.tsx";
import type { FollowUpComputer } from "./use-explainer-follow-ups.ts";

const anchor = {
  kind: "text" as const,
  path: "/p[1]",
  start: 0,
  end: 10,
  quote: "Mac goes to sleep",
  prefix: "",
  suffix: "",
  uniqueAtCapture: true,
};

function makeComputer(overrides: Partial<FollowUpComputer> = {}): FollowUpComputer {
  return {
    id: "env-1",
    name: "MacBook Pro",
    publicKey: "pub-1",
    online: true,
    latencyMs: null,
    linkedAt: new Date(1_700_000_000_000),
    lastSeenAt: new Date(1_700_000_000_000),
    generation: "1",
    ...overrides,
  };
}

function makeFollowUp(overrides: Partial<FollowUp> = {}): FollowUp {
  return {
    id: "8d0663ba-312b-4f43-960a-5ca775f8eb27",
    followUpId: "11111111-1111-4111-8111-111111111111",
    version: 1,
    htmlDigest: "A".repeat(43),
    sourceNoteDigest: "A".repeat(43),
    anchor,
    question: "Can it wake the Mac?",
    revision: 1,
    environmentId: "env-1",
    createdAt: 1_700_000_000_000,
    status: "answered",
    responder: "original-conversation",
    answer: "Only over the same network.",
    ...overrides,
  };
}

describe("computerOptionLabel", () => {
  it("shows expected original conversation vs new agent vs offline computer labels", () => {
    const mac = makeComputer();
    expect(
      computerOptionLabel({
        computer: mac,
        originEnvironmentId: "env-1",
        originAgent: "claude-code",
        expectedResponder: "original-conversation",
      }),
    ).toBe("Claude, original conversation");
    expect(
      computerOptionLabel({
        computer: mac,
        originEnvironmentId: "env-1",
        originAgent: "codex",
        expectedResponder: "original-conversation",
      }),
    ).toBe("Codex, original conversation");
    expect(
      computerOptionLabel({
        computer: mac,
        originEnvironmentId: "env-1",
        originAgent: "claude-code",
        expectedResponder: "new-agent",
      }),
    ).toBe("New agent on MacBook Pro");
    expect(
      computerOptionLabel({
        computer: makeComputer({ online: false }),
        originEnvironmentId: "env-1",
        originAgent: "claude-code",
        expectedResponder: "original-conversation",
      }),
    ).toBe("Claude on MacBook Pro");
  });
});

describe("FollowUpThreads", () => {
  it("renders truthful Original conversation vs New agent labels, Needs you choices, and focused state", () => {
    const onReply = vi.fn();
    const needsYou = makeFollowUp({
      followUpId: "22222222-2222-4222-8222-222222222222",
      status: "needs-you",
      responder: "original-conversation",
      answer: "Should the page explain how to turn it on?",
      choices: ["Add a short section", "Just a sentence"],
    });
    const fallback = makeFollowUp({
      followUpId: "33333333-3333-4333-8333-333333333333",
      status: "answered",
      responder: "new-agent",
      expectedResponder: "original-conversation",
      answer: "A new agent verified the fallback.",
    });

    render(
      <FollowUpThreads
        items={[needsYou, fallback]}
        computers={[makeComputer()]}
        marks={undefined}
        focusedFollowUpId={needsYou.followUpId}
        originAgent="claude-code"
        withdraw={vi.fn()}
        renderRetarget={() => null}
        openVersion={vi.fn()}
        onReply={onReply}
        canReply
        failed={false}
        pending={false}
      />,
    );

    const focusedCard = screen.getByLabelText("Thread on Mac goes to sleep", {
      selector: `[data-follow-up-id="${needsYou.followUpId}"]`,
    });
    expect(focusedCard.getAttribute("data-focused")).toBe("true");
    expect(screen.getByText("Original conversation")).toBeDefined();
    expect(screen.getByText("New agent")).toBeDefined();
    expect(screen.getByText("Needs you")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Add a short section" }));
    expect(onReply).toHaveBeenCalledWith(needsYou, "Add a short section", expect.any(Function));
  });
});
