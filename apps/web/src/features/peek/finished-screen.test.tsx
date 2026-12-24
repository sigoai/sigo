import { createTestQueryClient } from "@sigo/state/testing";
import { readFinishedScreen } from "@sigo/terminals/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import {
  EnvironmentContext,
  resolveEnvironmentSession,
} from "../environment/environment-context.ts";
import { FinishedScreen } from "./finished-screen.tsx";

vi.mock("@sigo/terminals/client", async (original) => ({
  ...(await original<typeof import("@sigo/terminals/client")>()),
  readFinishedScreen: vi.fn(),
}));

function show() {
  const session = resolveEnvironmentSession({
    service: new URL("https://service.example"),
    environmentId: "computer-1",
  });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <EnvironmentContext value={session}>
        <FinishedScreen
          reference={{ environmentId: "computer-1", coreId: "core-1", terminalId: "t1" }}
        />
      </EnvironmentContext>
    </QueryClientProvider>,
  );
}

test("a last screen that could not be read is not called lost, and can be read again", async () => {
  vi.mocked(readFinishedScreen).mockRejectedValueOnce(new Error("The connection is gone."));
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent("The last screen could not be read");
  expect(screen.queryByText("The computer no longer has its last screen.")).toBeNull();

  vi.mocked(readFinishedScreen).mockResolvedValueOnce("exit 0");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: "Last screen" })).toHaveTextContent("exit 0");
});

test("a last screen that the computer no longer has offers no other try", async () => {
  vi.mocked(readFinishedScreen).mockResolvedValueOnce(null);
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The computer no longer has its last screen.",
  );
  expect(screen.queryByRole("button")).toBeNull();
});
