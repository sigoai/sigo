import { setStringAsync } from "expo-clipboard";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("../ui/index.ts", async () => {
  const { useCopy } = await import("../ui/infra/use-copy/useCopy.ts");
  return { Button: "Button", useCopy };
});

import { ExplainerCopyButton } from "./explainer-copy-button.tsx";

it("says that the copy landed, and says so when it did not", async () => {
  const root = createRoot({ textComponentTypes: ["Button"] });
  act(() =>
    root.render(
      <ExplainerCopyButton
        value="https://app.sigo.sh/w/1"
        accessibilityLabel="Copy Workspace link"
        copied="Link copied"
      >
        Payments
      </ExplainerCopyButton>,
    ),
  );
  const button = () => root.container.queryAll((node) => node.type === "Button")[0];
  expect(button()?.props).toMatchObject({
    accessibilityLabel: "Copy Workspace link",
    children: "Payments",
  });

  await act(async () => button()?.props.onPress());
  expect(setStringAsync).toHaveBeenCalledWith("https://app.sigo.sh/w/1");
  expect(button()?.props).toMatchObject({
    accessibilityLabel: "Link copied",
    children: "Link copied",
  });

  vi.mocked(setStringAsync).mockRejectedValueOnce(new Error("Clipboard denied"));
  await act(async () => button()?.props.onPress());
  expect(button()?.props.children).toBe("Could not copy");
  act(() => root.unmount());
});
