import type { TaskLabelRow } from "@sigo/tasks/contract";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ClockProvider, createClockStore } from "../../ui/lib/clock.tsx";
import { PastWorkspaceLabels } from "./workspace-label-lifecycle.tsx";

const MINUTE = Date.UTC(2026, 11, 18, 12);

beforeEach(() => {
  vi.useFakeTimers({ now: MINUTE });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("never offers more than the 30 days when the shared clock is behind the deletion", () => {
  const clock = createClockStore();
  // Another relative time on the page keeps the clock at the last full minute.
  const release = clock.subscribe(() => undefined);
  const deletedAt = MINUTE + 30_000;
  vi.setSystemTime(deletedAt);
  const label: TaskLabelRow = {
    id: "refunds",
    name: "Refunds",
    nameKey: "refunds",
    description: "",
    color: "label-blue",
    groupId: null,
    mergedIntoId: null,
    archivedAt: null,
    deletedAt,
    createdBy: "mei",
    updatedBy: "mei",
    createdAt: MINUTE,
    updatedAt: deletedAt,
  };
  render(
    <ClockProvider store={clock}>
      <PastWorkspaceLabels
        view="Deleted"
        labels={[label]}
        counts={new Map()}
        renameId={undefined}
        hasName={() => false}
        onRequestName={() => undefined}
        onRestore={() => undefined}
      />
    </ClockProvider>,
  );

  expect(screen.getByRole("listitem", { name: "Refunds" }).textContent).toContain("30 days left");
  release();
});
