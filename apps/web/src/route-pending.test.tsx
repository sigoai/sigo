import { accountQueryKeys } from "@sigo/accounts/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "./router.tsx";

// What `/` shows while the Service has not answered yet.

const SERVICE = "https://relay.example.com";

function openHome(queryClient = createTestQueryClient()) {
  const history = createMemoryHistory({ initialEntries: [`/?service=${SERVICE}`] });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  // Without a token there is nothing to ask the Service, and sign-in follows at once.
  localStorage.setItem(`sigo-account:${SERVICE}`, "test-token");
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
});

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("shows the mark, and no page, until the session is known", async () => {
  openHome();
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(document.querySelector('[data-slot="loading-mark"]')).not.toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("Loading");
  expect(screen.queryByRole("heading")).toBeNull();
});

function signedIn() {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), {
    user: { id: "u1", name: "Ada", email: "ada@example.com" },
    session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
  });
  return queryClient;
}

test("shows My computers without its rows inside the shell once the session is known", async () => {
  openHome(signedIn());
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(screen.getByRole("heading", { name: "My computers" })).toBeVisible();
  expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeInTheDocument();
  expect(document.querySelector('[data-slot="my-computers-pending"]')).not.toBeNull();
  expect(document.querySelector('[data-slot="loading-mark"]')).toBeNull();
});

test("leads to sign-in when the list finds the session expired", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))),
  );
  const router = openHome(signedIn());
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(await screen.findByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/login");
});

test("says that the account cannot be reached when the list fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("offline"))),
  );
  openHome(signedIn());
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(await screen.findByText(/Could not reach the account service/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});
