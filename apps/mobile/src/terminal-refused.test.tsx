import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("./ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  FormScrollView: "FormScrollView",
}));
vi.mock("./account/computer-screen.tsx", () => ({
  refusalMessages: { device_revoked: "This phone was removed." },
}));

import { TerminalRefused } from "./terminal-refused.tsx";

it("shows progress while reconnecting and says when the computer could not be reached", async () => {
  let fail: (error: Error) => void = () => undefined;
  const onReconnect = vi.fn(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  const root = createRoot({ textComponentTypes: ["Button", "Callout"] });
  act(() =>
    root.render(
      <TerminalRefused refusal="device_revoked" pasteNotice="" onReconnect={onReconnect} />,
    ),
  );
  const button = () => root.container.queryAll((node) => node.type === "Button")[0];
  const failed = () =>
    root.container.queryAll((node) => node.props.testID === "terminal-reconnect-failed");

  act(() => button()?.props.onPress());
  expect(button()?.props.loading).toBe(true);
  await act(async () => fail(new Error("Timed out")));
  expect(button()?.props.loading).toBe(false);
  expect(failed()[0]?.props.children).toBe(
    "Could not reach this computer. Check that it is online and try again.",
  );

  onReconnect.mockResolvedValueOnce(undefined);
  await act(async () => button()?.props.onPress());
  expect(failed()).toHaveLength(0);
  act(() => root.unmount());
});
