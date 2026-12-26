import { EnvironmentUpdateRequired, type ComputerUpdateProgress } from "@sigo/environment/client";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { fakeEnvironmentConnection } from "../test/environment-connection.ts";
import type { CalloutAction } from "../ui/patterns/callout/Callout.tsx";
import { ComputerUpdateCallout } from "./computer-update-callout.tsx";

vi.mock("../chat-client.ts", () => ({ computerName: () => "MacBook Pro" }));
vi.mock("../ui/index.ts", () => ({ Callout: "Callout" }));

async function open(canUpdate: boolean, answers: readonly ComputerUpdateProgress[][] = []) {
  const queue = [...answers];
  const requestUpdate = vi.fn(async function* () {
    yield* queue.shift() ?? [];
  });
  const root = createRoot();
  act(() =>
    root.render(
      <ComputerUpdateCallout
        environment={fakeEnvironmentConnection({ requestUpdate })}
        update={new EnvironmentUpdateRequired("update_daemon", "0.1.31", canUpdate)}
        testID="update"
      />,
    ),
  );
  const shown = () => {
    const [callout] = root.container.queryAll((node) => node.type === "Callout");
    if (!callout) throw new Error("No callout.");
    return callout.props as { title: string; children: string; action?: CalloutAction };
  };
  return {
    requestUpdate,
    shown,
    press: () => act(async () => shown().action?.onPress()),
    leave: () => act(() => root.unmount()),
  };
}

it("updates the computer with one tap and says that the page opens by itself", async () => {
  const { shown, press, leave } = await open(true, [["downloading", "installing"]]);
  expect(shown()).toMatchObject({
    title: "Update Sigo on MacBook Pro",
    action: { label: "Update now" },
  });
  await press();
  expect(shown()).toMatchObject({
    title: "Updating Sigo on MacBook Pro",
    children: "Sigo restarts there. This page then opens by itself.",
  });
  expect(shown().action).toBeUndefined();
  leave();
});

it("names the next step when the computer did not update, and tries again", async () => {
  const { requestUpdate, shown, press, leave } = await open(true, [["failed"], ["upToDate"]]);
  await press();
  expect(shown()).toMatchObject({
    title: "Sigo on MacBook Pro did not update",
    action: { label: "Try again" },
  });
  await press();
  expect(shown().title).toBe("No update for MacBook Pro yet");
  expect(requestUpdate).toHaveBeenCalledTimes(2);
  leave();
});

it("offers no button on a computer that cannot update itself", async () => {
  const { shown, leave } = await open(false);
  expect(shown().action).toBeUndefined();
  leave();
});
