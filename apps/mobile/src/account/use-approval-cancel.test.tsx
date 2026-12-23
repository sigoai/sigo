import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import type { EnvironmentConnection } from "../environment/connection.ts";
import { useApprovalCancel, type ApprovalCancel } from "./use-approval-cancel.ts";

const cancelApproval = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../environment-api.ts", () => ({ cancelApproval }));

const connection = { enableEnrollment: vi.fn() } as unknown as EnvironmentConnection;

function Harness({
  code,
  answered,
  retry,
  onState,
}: {
  readonly code: string | undefined;
  readonly answered: boolean;
  readonly retry: () => void;
  readonly onState: (state: ApprovalCancel) => void;
}) {
  const state = useApprovalCancel(connection, code, answered, retry);
  useEffect(() => onState(state));
  return null;
}

it("ends in a visible cancelled state, asks again on request, and yields to a new request", async () => {
  const retry = vi.fn();
  let latest!: ApprovalCancel;
  const root = createRoot();
  const render = (code: string | undefined, answered = false) =>
    act(() =>
      root.render(
        <Harness
          code={code}
          answered={answered}
          retry={retry}
          onState={(state) => void (latest = state)}
        />,
      ),
    );

  render("123456");
  expect(latest.outcome).toBeUndefined();
  await act(async () => latest.cancel());
  expect(cancelApproval).toHaveBeenCalledWith(connection, expect.any(AbortSignal), "123456");
  expect(latest.outcome).toBe("cancelled");
  // The stream dropping its old request keeps the answer on screen.
  render(undefined);
  expect(latest.outcome).toBe("cancelled");

  act(() => latest.askAgain());
  expect(connection.enableEnrollment).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(latest.outcome).toBeUndefined();

  render("222222");
  cancelApproval.mockRejectedValueOnce(new Error("Offline"));
  await act(async () => latest.cancel());
  expect(latest.outcome).toBe("unconfirmed");
  render("333333");
  expect(latest.outcome).toBeUndefined();

  // Once the computer answered, a later pause of its stream does not bring the old outcome back.
  await act(async () => latest.cancel());
  expect(latest.outcome).toBe("cancelled");
  render(undefined, true);
  render(undefined);
  expect(latest.outcome).toBeUndefined();
  act(() => root.unmount());
});
