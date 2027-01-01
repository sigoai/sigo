import type { PendingApproval } from "@sigo/access/contract";
import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

import { deferred } from "../../testing/deferred.ts";
import { AccountInboxContext, type AccountInbox } from "../inbox/account-inbox.ts";
import { DeviceRequestDialog } from "./device-request-dialog.tsx";

const request: PendingApproval = {
  deviceId: "a".repeat(64),
  name: "iPad Air",
  kind: "tablet",
  code: "K7QM-2XFD",
  expiresAt: 600_000,
};

const listed = {
  currentDeviceId: "b".repeat(64),
  policy: "approve",
  approvals: [
    { deviceId: request.deviceId, code: request.code, expiresAtMs: request.expiresAt, state: 1 },
  ],
};

function show(answer: (call: FakeRpcCall) => unknown, asks: object = listed) {
  const calls: FakeRpcCall[] = [];
  const connectedRpc = createFakeRpcClient((call) => {
    if (call.method === "ListDevices") return asks;
    calls.push(call);
    return answer(call);
  });
  const client = {
    target: { service: new URL("https://sigo.example"), environmentId: "mac", via: "relay" },
    connectedRpc,
  };
  const queries = createSigoQueryClient();
  const page = (devices: AccountInbox["devices"]) => (
    <QueryClientProvider client={queries}>
      <AccountInboxContext value={{ devices, clientFor: () => client } as unknown as AccountInbox}>
        <DeviceRequestDialog />
      </AccountInboxContext>
    </QueryClientProvider>
  );
  const first = { environmentId: "mac", computer: "Mac", cloud: false, requests: [request] };
  const { rerender } = render(page([first]));
  return { calls, first, update: (devices: AccountInbox["devices"]) => rerender(page(devices)) };
}

async function approve() {
  const button = screen.getByRole("button", { name: "Approve" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

test("an approval names the code compared and stays visible while the list refreshes", async () => {
  const reply = deferred<object>();
  const { calls, update } = show(() => reply.promise);
  await approve();
  expect(await screen.findByRole("button", { name: "Connecting…" })).toBeDisabled();
  expect(calls).toMatchObject([
    { method: "ApproveDevice", input: { code: "K7QM-2XFD", expiresAtMs: 600_000 } },
  ]);
  update([]);
  reply.resolve({});
  expect(await screen.findByRole("button", { name: "Done" })).toBeVisible();
  expect(screen.getByRole("dialog")).toHaveAccessibleName("iPad Air is connected to Mac");
});

test("a device showing a different code is refused even on a computer that ignores the code", async () => {
  const [asked] = listed.approvals;
  const { calls } = show(() => ({}), {
    ...listed,
    approvals: [{ ...asked, code: "ZZZZ-9999" }],
  });
  await approve();
  expect(await screen.findByRole("alert")).toHaveTextContent("the device now shows another code");
  expect(calls).toHaveLength(0);
});

test("an expired request loses its buttons when the computer stops listing it", async () => {
  const { update } = show(() => {
    throw new DaemonRpcError(StatusCode.NOT_FOUND, "unknown_request", "Not found.");
  });
  await approve();
  expect(await screen.findByRole("alert")).toHaveTextContent("the device now shows another code");
  update([]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a click aimed at the page just covered never lets a device in", async () => {
  const { calls } = show(() => ({}));
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await Promise.resolve();
  expect(calls).toHaveLength(0);
  await approve();
  await waitFor(() => expect(calls).toHaveLength(1));
});

test("putting one request aside leaves another computer and a new code eligible", () => {
  const { first, update } = show(() => ({}));
  const other = { ...first, environmentId: "server", computer: "Tokyo", cloud: true };
  update([other, first]);
  expect(screen.getByRole("dialog")).toHaveAccessibleName("iPad Air wants to connect to Mac");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByRole("dialog")).toHaveAccessibleName("iPad Air wants to connect to Tokyo");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  update([first, other]);
  expect(screen.queryByRole("dialog")).toBeNull();
  update([{ ...first, requests: [{ ...request, code: "ZZZZ-9999" }] }]);
  expect(screen.getByRole("dialog")).toHaveTextContent("ZZZZ-9999");
});

test.each([
  { method: "Escape", computers: ["Mac"] },
  { method: "Escape", computers: ["Mac", "Tokyo"] },
  { method: "Close", computers: ["Mac", "Tokyo"] },
])("returns to the original focus after $method on $computers", async ({ method, computers }) => {
  render(<textarea aria-label="Draft" />);
  const draft = screen.getByRole("textbox", { name: "Draft" });
  draft.focus();
  const { first, update } = show(() => ({}));
  const other = { ...first, environmentId: "server", computer: "Tokyo", cloud: true };
  if (computers.length > 1) update([first, other]);
  for (const computer of computers) {
    const heading = screen.getByRole("heading", {
      name: `iPad Air wants to connect to ${computer}`,
    });
    await waitFor(() => expect(heading).toHaveFocus());
    if (method === "Escape") fireEvent.keyDown(heading, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: "Close" }));
  }
  await waitFor(() => expect(draft).toHaveFocus());
});
