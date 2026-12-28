import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vitest";

import { useCloseDialogOnRouteChange } from "./use-close-dialog-on-route-change.ts";

function Page() {
  const [open, setOpen] = useState(false);
  useCloseDialogOnRouteChange(open, setOpen);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {open ? "Dialog open" : "Dialog closed"}
      </button>
      <Outlet />
    </>
  );
}

/** A page whose code arrives only when `arrive` is called. */
async function openApp() {
  let arrive = () => {};
  const promise = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const root = createRootRoute({ component: Page });
  const home = createRoute({ getParentRoute: () => root, path: "/", component: () => "Home" });
  const slow = createRoute({
    getParentRoute: () => root,
    path: "/computers",
    loader: () => promise,
    component: () => "Slow page",
  });
  const router = createRouter({
    routeTree: root.addChildren([home, slow]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router as never} />);
  await screen.findByText("Home");
  return { router, arrive };
}

test("a page that arrives after the dialog opened over its address leaves the dialog open", async () => {
  const { router, arrive } = await openApp();
  act(() => void router.navigate({ to: "/computers" }));
  await waitFor(() => expect(router.latestLocation.pathname).toBe("/computers"));
  act(() => screen.getByRole("button").click());
  await act(async () => arrive());
  await screen.findByText("Slow page");
  expect(screen.getByRole("button").textContent).toBe("Dialog open");
});

test("going to another page closes the dialog", async () => {
  const { router, arrive } = await openApp();
  act(() => screen.getByRole("button").click());
  arrive();
  await act(() => router.navigate({ to: "/computers" }));
  await waitFor(() => expect(screen.getByRole("button").textContent).toBe("Dialog closed"));
});
