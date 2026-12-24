import { createSigoQueryClient, queryKeys } from "@sigo/state/react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { fakeEnvironmentConnection } from "../test/environment-connection.ts";
import { ApprovalPending } from "./join.ts";
import { relayConnectionFor } from "./relay.ts";
import { useApprovedReads } from "./use-approved-reads.ts";

vi.mock("./relay.ts", () => ({ relayConnectionFor: vi.fn() }));

const SERVICE = new URL("https://sigo.example");

it("repeats only the reads that waited for the approval", async () => {
  let live = () => {};
  vi.mocked(relayConnectionFor).mockReturnValue(
    fakeEnvironmentConnection({
      observeLive(listener) {
        live = listener;
        return () => undefined;
      },
    }),
  );
  const models = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new ApprovalPending({ code: "ABCD-1234", expiresAt: 1_000 }))
    .mockResolvedValue("models");
  const other = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("invalid reply"));
  let shown: string | undefined;
  function Probe() {
    useApprovedReads(SERVICE, "mac");
    shown = useQuery({ queryKey: queryKeys.environment("env", "models"), queryFn: models }).data;
    useQuery({ queryKey: queryKeys.environment("env", "other"), queryFn: other });
    return null;
  }
  const queries = createSigoQueryClient();
  const renderer = createRoot();
  await act(async () =>
    renderer.render(
      <QueryClientProvider client={queries}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() => expect(queries.isFetching()).toBe(0));
  expect(shown).toBeUndefined();

  await act(async () => live());

  await vi.waitFor(() => expect(shown).toBe("models"));
  expect(models).toHaveBeenCalledTimes(2);
  expect(other).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
  queries.clear();
});
