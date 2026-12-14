import type { RoutineSummary } from "@sigo/routines/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { TriggersAndAutomationsSection } from "./triggers-and-automations-section.tsx";

const setMuted = vi.fn();
const toggle = vi.fn();
const update = vi.fn();
const remove = vi.fn();
let routines: RoutineSummary[] = [];
let notificationsMuted = false;

vi.mock("./routines-api.ts", () => ({
  useBotRoutines: () => ({
    data: { routines, notificationsMuted },
    isLoading: false,
    create: { mutate: vi.fn(), isPending: false },
    update: { mutate: update, isPending: false },
    remove: { mutate: remove, isPending: false },
    toggle: { mutate: toggle, isPending: false },
    setMuted: { mutate: setMuted, isPending: false },
  }),
}));

const morningTriage: RoutineSummary = {
  id: "routine_1",
  environmentId: "env_1",
  botId: "bot_1",
  name: "Morning triage",
  instructions: "Summarize open issues.",
  trigger: { kind: "schedule", scheduleKind: "cron", cron: "0 9 * * 1-5", timezone: "UTC" },
  modelSlot: "brain",
  enabled: true,
  cooldownMs: 0,
  lastNotifiedAt: null,
  lastFiredAt: null,
  nextRunAt: null,
  version: 3,
  createdAt: 1,
  updatedAt: 1,
};

function renderSection() {
  render(<TriggersAndAutomationsSection environmentId="env_1" botId="bot_1" botName="Iris" />);
}

beforeEach(() => {
  for (const mock of [setMuted, toggle, update, remove]) mock.mockReset();
  routines = [];
  notificationsMuted = false;
  // The viewer is at UTC+8, so the UTC cron 0 9 * * 1-5 reads as weekdays at 17:00.
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-480);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Triggers and automations in Bot settings", () => {
  test("with no routines, one quiet row offers Add routine and opens the routine form", () => {
    renderSection();

    expect(screen.getByText("Wake Iris on a schedule, condition, or webhook.")).toBeTruthy();
    expect(screen.getByText("No routines yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add routine" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(screen.getByText("Mon–Fri at 09:00, your time (UTC+8)")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Model slot" })).toBeNull();
  });

  test("Mute routine notifications is a Switch", () => {
    renderSection();

    const mute = screen.getByRole("switch", { name: "Mute routine notifications" });
    expect(mute.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(mute);
    expect(setMuted).toHaveBeenCalledWith(true);
  });

  test("a routine is a row with its schedule in local time and a Switch that turns it off", () => {
    routines = [morningTriage];
    renderSection();

    expect(screen.queryByText("No routines yet")).toBeNull();
    expect(screen.getByText("Weekdays at 17:00")).toBeTruthy();
    const enabled = screen.getByRole("switch", { name: "Toggle Morning triage" });
    expect(enabled.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(enabled);
    expect(toggle).toHaveBeenCalledWith({
      routineId: "routine_1",
      enabled: false,
      expectedVersion: 3,
    });
  });

  test("Delete in the row menu asks first and deletes only after confirming", async () => {
    const user = userEvent.setup();
    routines = [morningTriage];
    renderSection();

    await user.click(screen.getByRole("button", { name: "More actions for Morning triage" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Delete “Morning triage”?");
    expect(remove).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(remove).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "More actions for Morning triage" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete…" }));
    await user.click(await screen.findByRole("button", { name: "Delete routine" }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]?.[0]).toEqual({ routineId: "routine_1", expectedVersion: 3 });
  });

  test("clicking a row opens it for editing, and its Delete also asks first", async () => {
    const user = userEvent.setup();
    routines = [morningTriage];
    renderSection();

    await user.click(screen.getByText("Morning triage"));
    expect(screen.getByText("Edit routine")).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe(
      "Morning triage",
    );
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Repeat" }).value).toBe(
      "weekdays",
    );

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
  });

  test("saving an edited routine keeps its model slot and its UTC schedule", async () => {
    const user = userEvent.setup();
    routines = [morningTriage];
    renderSection();

    await user.click(screen.getByText("Morning triage"));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[0]).toMatchObject({
      routineId: "routine_1",
      expectedVersion: 3,
      modelSlot: "brain",
      trigger: { kind: "schedule", scheduleKind: "cron", cron: "0 9 * * 1-5", timezone: "UTC" },
    });
  });
});
