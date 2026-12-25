import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, expect, it, vi } from "vitest";

const HOST_KEY = "h".repeat(43);

vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("../account/account-api.ts", () => ({
  accountApi: () => ({
    readEnvironments: async () => ({
      quota: 5,
      environments: [
        computer("mac", "MacBook Pro", { kind: "installed", hostKey: HOST_KEY }),
        computer("dev", "MacBook Pro (main)", {
          kind: "development",
          hostKey: HOST_KEY,
          label: "main",
        }),
        computer("old", "vps-tokyo"),
      ],
    }),
  }),
}));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: vi.fn() }));
vi.mock("./explainer-follow-up-device.ts", () => ({ trustedExplainerDevice: vi.fn() }));
vi.mock("./explainer-request.ts", () => ({
  mobileExplainerBearer: async () => "session",
  mobileExplainerRequest: vi.fn(),
}));

import { useMobileFollowUpComputers } from "./explainer-follow-ups.ts";

function computer(id: string, name: string, origin?: object) {
  return { id, name, linkedAt: new Date(0), online: true, ...(origin && { origin }) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The computers that a follow-up can be sent to, by name. */
async function offered() {
  let names: string[] | undefined;
  function Picker() {
    const directory = useMobileFollowUpComputers(
      { service: new URL("https://service.example"), accountId: "acct-1", bearerHash: "a" },
      true,
    );
    names = directory.data?.map(({ label }) => label);
    return null;
  }
  const root = createRoot();
  await act(async () =>
    root.render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Picker />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(async () => {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
    expect(names).toBeDefined();
  });
  act(() => root.unmount());
  return names;
}

it("offers a development instance for a follow-up only in a development build", async () => {
  vi.stubGlobal("__DEV__", false);
  expect(await offered()).toEqual(["MacBook Pro", "vps-tokyo"]);
  vi.stubGlobal("__DEV__", true);
  expect(await offered()).toEqual(["MacBook Pro", "MacBook Pro (main)", "vps-tokyo"]);
});
