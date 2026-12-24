import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";

import {
  EnvironmentContext,
  resolveEnvironmentSession,
} from "../environment/environment-context.ts";
import { PeekProvider } from "../peek/peek-slot.tsx";
import { insertInto } from "./terminal-inserts.ts";
import { TerminalPane, type TerminalPaneSlots } from "./terminal-pane.tsx";

// jsdom has no Worker and no canvas backend, so the terminal stops as in a browser without a GPU.

const environmentId = "computer-1";
const queries = createTestQueryClient();
const reference = { environmentId, coreId: "core-1", terminalId: "t1" };

afterEach(cleanup);

function pane(slots: TerminalPaneSlots) {
  const session = resolveEnvironmentSession({
    service: new URL("https://service.example"),
    environmentId,
  });
  return (
    <QueryClientProvider client={queries}>
      <PeekProvider>
        <EnvironmentContext value={session}>
          <TerminalPane reference={reference} title="zsh" {...slots} />
        </EnvironmentContext>
      </PeekProvider>
    </QueryClientProvider>
  );
}

test("actions sit in the title row of the terminal", async () => {
  render(pane({ actions: <button type="button">Chat</button> }));
  const row = screen.getByRole("heading", { name: "zsh" }).parentElement;
  if (!row) throw new Error("The title has a row.");
  expect(within(row).getByRole("button", { name: "Chat" })).toBeVisible();
  expect(await screen.findByRole("alert")).toBeVisible();
});

test("an overlay covers the body, and the terminal under it stays mounted out of reach", async () => {
  const { rerender } = render(pane({}));
  await screen.findByRole("alert");
  const input = screen.getByLabelText("Terminal input");
  expect(input.closest("[inert]")).toBeNull();

  rerender(pane({ overlay: <p>Conversation</p> }));
  expect(screen.getByText("Conversation").closest("[inert]")).toBeNull();
  expect(screen.getByLabelText("Terminal input")).toBe(input);
  expect(input.closest("[inert]")).not.toBeNull();
  expect(screen.getByRole("heading", { name: "zsh" }).closest("[inert]")).toBeNull();

  rerender(pane({}));
  expect(screen.getByLabelText("Terminal input")).toBe(input);
  expect(input.closest("[inert]")).toBeNull();
});

function Message() {
  const [text, setText] = useState("look at");
  return (
    <textarea aria-label="Message" value={text} onChange={(event) => setText(event.target.value)} />
  );
}

test("a path goes into the message that covers the terminal, and nowhere while that is gone", async () => {
  const { rerender, unmount } = render(pane({ overlay: <Message /> }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  field.setSelectionRange(7, 7);
  act(() => expect(insertInto(reference, "/repo/a.ts")).toBe(true));
  expect(field).toHaveValue("look at /repo/a.ts");
  expect(field).toHaveFocus();

  // The terminal itself is not connected.
  rerender(pane({}));
  expect(insertInto(reference, "/repo/a.ts")).toBe(false);
  unmount();
  expect(insertInto(reference, "/repo/a.ts")).toBe(false);
});
