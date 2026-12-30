import { act } from "react";
import { createRoot, type Root } from "test-renderer";
import { beforeEach, expect, test, vi } from "vitest";

import type { ComputerInbox } from "./account-inbox-feed.ts";
import { NotifyOffer } from "./notify-offer.tsx";

const system = vi.hoisted(() => ({
  status: "undetermined",
  answer: { status: "granted", granted: true },
  register: vi.fn(async () => undefined),
}));
vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("expo-notifications", () => ({
  PermissionStatus: { UNDETERMINED: "undetermined" },
  getPermissionsAsync: async () => ({ status: system.status }),
  requestPermissionsAsync: async () => system.answer,
}));
vi.mock("../push-notifications.ts", () => ({ registerPushAll: system.register }));
vi.mock("../ui/index.ts", () => ({ Button: "Button" }));

const service = new URL("https://sigo.test");
const inboxes = [
  { computer: { id: "mac" }, connected: true },
  { computer: { id: "vps" }, connected: false },
] as unknown as readonly ComputerInbox[];

async function show() {
  const renderer = createRoot({ textComponentTypes: ["Text", "Button"] });
  await act(async () => renderer.render(<NotifyOffer service={service} inboxes={inboxes} />));
  return renderer;
}
const allow = (renderer: Root) =>
  renderer.container.queryAll(({ props }) => props.testID === "notify-offer-allow")[0];
const press = (renderer: Root) => act(async () => (allow(renderer)?.props.onPress as () => void)());

beforeEach(() => {
  system.status = "undetermined";
  system.answer = { status: "granted", granted: true };
  system.register.mockClear();
});

test("is there only until the phone was asked", async () => {
  expect(allow(await show())).toBeDefined();
  system.status = "denied";
  expect(allow(await show())).toBeUndefined();
});

test("a yes registers the computers that are connected and takes the line away", async () => {
  const renderer = await show();
  await press(renderer);
  expect(system.register).toHaveBeenCalledWith(service, ["mac"], expect.any(AbortSignal));
  expect(allow(renderer)).toBeUndefined();
});

test("a no registers nothing and takes the line away as well", async () => {
  system.answer = { status: "denied", granted: false };
  const renderer = await show();
  await press(renderer);
  expect(system.register).not.toHaveBeenCalled();
  expect(allow(renderer)).toBeUndefined();
});
