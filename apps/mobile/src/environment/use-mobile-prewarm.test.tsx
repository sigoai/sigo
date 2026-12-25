import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { useMobilePrewarm } from "./use-mobile-prewarm.ts";

const syncMobilePrewarm = vi.hoisted(() => vi.fn());
vi.mock("./relay.ts", () => ({ syncMobilePrewarm }));

const service = new URL("https://bots.example.test");
const computers = [
  { id: "mac", name: "Mac", online: true, origin: { kind: "installed" } },
  { id: "cloud", name: "Cloud", online: true, origin: { kind: "cloud" } },
] as unknown as AccountEnvironments["environments"];
const usage = (state: string, exhausted = false) =>
  ({
    exhausted,
    environments: [{ environmentId: "cloud", state }],
  }) as unknown as CloudUsageSummary;

function Probe({ value }: { readonly value: CloudUsageSummary | undefined }) {
  useMobilePrewarm(service, computers, value);
  return null;
}

it.each([
  ["is not known", undefined, ["mac"]],
  ["says it sleeps", usage("hibernated"), ["mac"]],
  ["says no time is left", usage("running", true), ["mac"]],
  ["says it runs", usage("running"), ["mac", "cloud"]],
])("connects a cloud computer early only if it runs: usage %s", (_name, value, expected) => {
  const root = createRoot();
  act(() => root.render(<Probe value={value} />));
  const connected: AccountEnvironments["environments"] = syncMobilePrewarm.mock.lastCall?.[1];
  expect(connected.map(({ id }) => id)).toEqual(expected);
  act(() => root.unmount());
});
