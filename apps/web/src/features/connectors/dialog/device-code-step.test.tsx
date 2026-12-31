import { useDeviceSignIn } from "@sigo/connectors/headless";
import { ConnectorsService, DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

import { DeviceCodeStep } from "./device-code-step.tsx";
import { InDialog } from "./step-frame.tsx";

const start = vi.fn();
const poll = vi.fn();
const onConnected = vi.fn();
const onUseToken = vi.fn();
const openPage = vi.fn();
const rpc = {
  unary: (method: unknown, request: unknown) =>
    method === ConnectorsService.method.startConnectorDeviceSignIn ? start(request) : poll(request),
} as never;

const waiting = { outcome: { case: "waiting", value: { retryAfterMs: 10 } } };
const connection = {
  id: "conn_1",
  environmentId: "env",
  connectorId: "github",
  kind: "catalog",
  displayName: "GitHub (zio-314)",
  externalAccountId: "github:1",
  externalAccountLabel: "zio-314",
  scopes: [],
  status: "active",
  updatedAt: 1,
};

function Step() {
  const signIn = useDeviceSignIn("env", rpc, { connectorId: "github" }, onConnected);
  return (
    <DeviceCodeStep
      name="GitHub"
      signIn={signIn}
      who="Iris"
      computerName="MacBook Pro"
      accessUrl="https://github.com/apps/sigoai/installations/new"
      onUseToken={onUseToken}
      onCancel={() => undefined}
    />
  );
}

function open() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <InDialog value={false}>
        <Step />
      </InDialog>
    </QueryClientProvider>,
  );
}

const refused = (code: string, message: string) =>
  new DaemonRpcError(StatusCode.FAILED_PRECONDITION, code, message);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("open", openPage);
  let codes = 0;
  start.mockImplementation(() => {
    codes += 1;
    return Promise.resolve({
      signInId: `device_${codes}`,
      userCode: `WDJB-000${codes}`,
      verificationUrl: "https://github.com/login/device",
      expiresAt: Date.now() + 899_000,
      retryAfterMs: 10,
    });
  });
  poll.mockResolvedValue(waiting);
});

test("the owner copies the code, opens GitHub, and the connection is there", async () => {
  const user = userEvent.setup();
  open();
  expect(await screen.findByLabelText("Code for GitHub")).toHaveTextContent("WDJB-0001");
  expect(screen.getByText("github.com/login/device")).toBeVisible();

  await user.click(screen.getByRole("button", { name: /^Copy and open GitHub/ }));
  expect(await navigator.clipboard.readText()).toBe("WDJB-0001");
  expect(openPage).toHaveBeenCalledWith(
    "https://github.com/login/device",
    "_blank",
    "noopener,noreferrer",
  );
  expect(screen.getByText("Waiting for GitHub…")).toBeVisible();
  expect(screen.getByText(/The code works for 15 minutes\./)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Open GitHub again" }));
  expect(openPage).toHaveBeenCalledTimes(2);
  expect(onConnected).not.toHaveBeenCalled();

  poll.mockResolvedValue({ outcome: { case: "done", value: { connection } } });
  await waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
  expect(onConnected).toHaveBeenCalledWith(expect.objectContaining({ id: "conn_1" }));
  const polls = poll.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(poll).toHaveBeenCalledTimes(polls);
});

test("opens GitHub before an asynchronous clipboard write finishes", async () => {
  const user = userEvent.setup();
  let resolveCopy: (() => void) | undefined;
  const pendingCopy = new Promise<void>((resolve) => {
    resolveCopy = resolve;
  });
  vi.spyOn(navigator.clipboard, "writeText").mockReturnValue(pendingCopy);

  open();
  expect(await screen.findByLabelText("Code for GitHub")).toHaveTextContent("WDJB-0001");

  await user.click(screen.getByRole("button", { name: /^Copy and open GitHub/ }));

  expect(openPage).toHaveBeenCalledWith(
    "https://github.com/login/device",
    "_blank",
    "noopener,noreferrer",
  );
  resolveCopy?.();
});

test("an owner without repositories chooses them, or leaves it for later", async () => {
  const choosing = {
    outcome: { case: "done", value: { connection, chooseAccessRetryAfterMs: 10 } },
  };
  poll.mockResolvedValue(choosing);
  const { unmount } = open();
  expect(
    await screen.findByRole("heading", { name: "Choose repositories on GitHub" }),
  ).toBeVisible();
  expect(screen.getByText(/^You are signed in as zio-314, but Iris can see only/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /^Choose repositories/ }));
  expect(openPage).toHaveBeenCalledWith(
    "https://github.com/apps/sigoai/installations/new",
    "_blank",
    "noopener,noreferrer",
  );
  expect(screen.getByText("Waiting for GitHub…")).toBeVisible();
  expect(onConnected).not.toHaveBeenCalled();
  poll.mockResolvedValue({ outcome: { case: "done", value: { connection } } });
  await waitFor(() => expect(onConnected).toHaveBeenCalledOnce());
  unmount();

  poll.mockResolvedValue(choosing);
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
  expect(onConnected).toHaveBeenCalledTimes(2);
});

test("a code that was not entered in time leads to a new one", async () => {
  poll.mockRejectedValueOnce(
    new DaemonRpcError(StatusCode.INVALID_ARGUMENT, DOMAIN_CODES.INVALID_OAUTH_STATE, "Too late."),
  );
  open();
  expect(await screen.findByLabelText("Expired code for GitHub")).toHaveTextContent("WDJB-0001");
  expect(screen.getByText("The code was not entered in time. Nothing was changed.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /^Get a new code/ }));
  expect(await screen.findByLabelText("Code for GitHub")).toHaveTextContent("WDJB-0002");
  await waitFor(() => expect(poll).toHaveBeenLastCalledWith({ signInId: "device_2" }));
});

test("a refusal says why and offers another try or a token", async () => {
  poll.mockRejectedValue(
    refused(DOMAIN_CODES.SIGN_IN_FAILED, "The sign-in was cancelled. Nothing was changed."),
  );
  open();
  expect(await screen.findByRole("heading", { name: "GitHub is not connected" })).toBeVisible();
  expect(screen.getByText("The sign-in was cancelled. Nothing was changed.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Use a token instead" }));
  expect(onUseToken).toHaveBeenCalledOnce();
  poll.mockResolvedValue(waiting);
  await userEvent.click(screen.getByRole("button", { name: /^Try again/ }));
  expect(await screen.findByLabelText("Code for GitHub")).toHaveTextContent("WDJB-0002");
});

test("a computer that cannot be reached for a code says so, and an unmounted step asks no more", async () => {
  start.mockRejectedValueOnce(new Error("offline"));
  const { unmount } = open();
  expect(await screen.findByText(/^MacBook Pro could not be reached/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /^Try again/ }));
  await screen.findByLabelText("Code for GitHub");
  await waitFor(() => expect(poll).toHaveBeenCalled());
  unmount();
  const polls = poll.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(poll).toHaveBeenCalledTimes(polls);
});
