import type { RoutineSummary } from "@sigo/routines/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { TriggersAndAutomationsSection } from "./triggers-and-automations-section.tsx";

const setMuted = vi.fn();
const toggle = vi.fn();
let routines: RoutineSummary[] = [];
let notificationsMuted = false;

const idle = () => ({ mutate: vi.fn(), isPending: false });

vi.mock("./routines-api.ts", () => ({
  useBotRoutines: () => ({
    data: { routines, notificationsMuted },
    isLoading: false,
    create: idle(),
    update: idle(),
    remove: idle(),
    toggle: { mutate: toggle, isPending: false },
    setMuted: { mutate: setMuted, isPending: false },
  }),
}));

function renderSection() {
  render(<TriggersAndAutomationsSection environmentId="env_1" botId="bot_1" botName="Iris" />);
}

beforeEach(() => {
  setMuted.mockReset();
  toggle.mockReset();
  routines = [];
  notificationsMuted = false;
});

describe("Triggers and automations in Bot settings", () => {
  test("with no routines, one quiet row offers Add routine and opens the routine form", () => {
    renderSection();

    expect(screen.getByText("Wake Iris on a schedule, condition, or webhook.")).toBeTruthy();
    expect(screen.getByText("No routines yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add routine" }));
    expect(screen.getByRole("textbox", { name: "Routine name" })).toBeTruthy();
  });

  test("Mute routine notifications is a Switch", () => {
    renderSection();

    const mute = screen.getByRole("switch", { name: "Mute routine notifications" });
    expect(mute.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(mute);
    expect(setMuted).toHaveBeenCalledWith(true);
  });

  test("a routine is a row whose Switch turns it off", () => {
    routines = [
      {
        id: "routine_1",
        environmentId: "env_1",
        botId: "bot_1",
        name: "Morning triage",
        instructions: "Summarize open issues.",
        trigger: { kind: "schedule", scheduleKind: "cron", cron: "0 9 * * 1-5" },
        modelSlot: "brain",
        enabled: true,
        cooldownMs: 0,
        lastNotifiedAt: null,
        lastFiredAt: null,
        nextRunAt: null,
        version: 3,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    renderSection();

    expect(screen.queryByText("No routines yet")).toBeNull();
    expect(screen.getByText("Morning triage")).toBeTruthy();
    const enabled = screen.getByRole("switch", { name: "Toggle Morning triage" });
    expect(enabled.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(enabled);
    expect(toggle).toHaveBeenCalledWith({
      routineId: "routine_1",
      enabled: false,
      expectedVersion: 3,
    });
  });
});
