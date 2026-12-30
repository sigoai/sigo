import { expect, test } from "vitest";

import { initialRoute, parseLedger } from "../src/workspace-ledger.ts";

test("rejects forged recovery transitions, unissued bindings and invalid Task reservations", () => {
  const id = "example";
  const route = initialRoute(id);
  const candidate = id + "~" + crypto.randomUUID();
  const issued = (binding: string) => binding === candidate;
  const ledger = {
    route,
    taskNumberLimit: 1024,
    taskNumberReservation: { bindingId: id, floor: 0 },
  };
  expect(parseLedger(id, ledger, issued)).toEqual(ledger);
  const operationId = crypto.randomUUID();
  const preparing = {
    ...ledger,
    grantHash: "a".repeat(64),
    candidate,
    candidateGeneration: 2,
    pending: { ...route, operationId, phase: "freezing" },
  };
  expect(parseLedger(id, preparing, issued)).toEqual(preparing);
  for (const invalid of [
    { ...ledger, other: true },
    { ...ledger, taskNumberLimit: 1.5 },
    { ...ledger, taskNumberReservation: { bindingId: id, floor: 1025 } },
    { ...ledger, taskNumberReservation: { bindingId: "other", floor: 0 } },
    { ...ledger, route: { ...route, bindingId: candidate } },
    { ...preparing, candidate: id + "~" + crypto.randomUUID() },
    { ...preparing, candidateGeneration: 1 },
    { ...preparing, pending: { ...preparing.pending, phase: "open" } },
    { ...preparing, pending: { ...preparing.pending, workspaceId: "other" } },
  ])
    expect(() => parseLedger(id, invalid, issued)).toThrow(Error);
});
