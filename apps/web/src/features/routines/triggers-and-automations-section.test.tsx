import type { RoutineHit, RoutineSummary } from "@sigo/routines/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { forgetBotWorkOf } from "../bots/bot-drafts.ts";
import { RoutinesPage } from "./triggers-and-automations-section.tsx";

const start = vi.fn();
let replayableWebhookAt: number | undefined;
const setMuted = vi.fn();
const toggle = vi.fn();
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();
let routines: RoutineSummary[] = [];
let history: RoutineHit[] = [];
let notificationsMuted = false;

vi.mock("./routines-api.ts", () => ({
  useRoutineHistory: () => ({
    data: { routine: routines[0], hits: history, replayableWebhookAt },
    isPending: false,
    isError: false,
  }),
  useBotRoutines: () => ({
    runNow: { isPending: false, mutate: start },
    data: { routines, notificationsMuted },
    isLoading: false,
    create: { mutateAsync: create, isPending: false },
    update: { mutateAsync: update, isPending: false },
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
  enabled: true,
  cooldownMs: 0,
  lastNotifiedAt: null,
  lastFiredAt: null,
  nextRunAt: null,
  version: 3,
  createdAt: 1,
  updatedAt: 1,
  disabledReason: null,
  canEnable: true,
};

function renderSection(online = true) {
  return render(
    <RoutinesPage
      online={online}
      environmentId="env_1"
      botId="bot_1"
      botName="Iris"
      onBack={vi.fn()}
    />,
  );
}

beforeEach(() => {
  for (const mock of [setMuted, toggle, create, update, remove]) mock.mockReset();
  update.mockResolvedValue({ routine: morningTriage });
  routines = [];
  history = [];
  replayableWebhookAt = undefined;
  start.mockReset();
  notificationsMuted = false;
  // The viewer is at UTC+8, so the UTC cron 0 9 * * 1-5 reads as weekdays at 17:00.
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-480);
});

afterEach(() => {
  forgetBotWorkOf(undefined);
  vi.restoreAllMocks();
});

describe("Routines of a Bot", () => {
  test("with no routines, a note says what they are and Add opens the form", () => {
    renderSection();

    expect(
      screen.getByText("What Iris does at a set time, or when something happens."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a routine" }));
    expect(screen.queryByRole("switch", { name: "Notify me about these" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Name" })).toBeTruthy();
    expect(screen.getByText("Mon–Fri at 09:00, your time (UTC+8)")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Model slot" })).toBeNull();
  });

  test("newest first, a report and quiet, superseded, failed and working times", () => {
    routines = [morningTriage];
    const states: RoutineHit["state"][] = [
      { kind: "nothingToReport" },
      { kind: "superseded" },
      { kind: "failed", reason: "Access expired", nextStep: "Sign in again." },
      { kind: "reported", report: "One new issue" },
      { kind: "working" },
    ];
    history = states.map((state, i) => ({
      state,
      id: String(i),
      routineId: morningTriage.id,
      botId: morningTriage.botId,
      conversationId: "conversation" + i,
      turnId: "turn" + i,
      triggerKind: "schedule",
      triggerSummary: "Weekdays",
      scheduledFor: i,
      manual: false,
      createdAt: i,
      finishedAt: null,
      tainted: false,
      pushSuppressedReason: null,
    }));
    renderSection();
    fireEvent.click(screen.getByText("Morning triage"));
    expect(screen.getByRole("region", { name: "What happened" }).textContent).toMatch(
      /Iris is working on it.*One new issue.*Access expired.*Failed.*A newer one took its place.*Nothing to report/,
    );
    expect(screen.queryByText("Sign in again.")).toBeNull();
    expect(screen.getByRole("button", { name: "Start now" })).toBeDisabled();
  });

  test("a cached page explains why it cannot start while offline", () => {
    routines = [morningTriage];
    renderSection(false);
    fireEvent.click(screen.getByText("Morning triage"));
    expect(screen.getByText("Computer offline")).toBeVisible();
    expect(screen.getByRole("button", { name: "Start now" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Morning triage" })).toBeDisabled();
  });

  test("Start now sends this Routine once and stays on its page", () => {
    routines = [morningTriage];
    renderSection();
    fireEvent.click(screen.getByText("Morning triage"));
    fireEvent.click(screen.getByRole("button", { name: "Start now" }));
    expect(start.mock.calls[0]?.[0]).toBe(morningTriage.id);
    expect(screen.getByText("What happened")).toBeVisible();
  });

  test.each([
    ["model", "Waits for a model"],
    ["capacity", "Waits for its turn"],
    ["decision", "Iris needs your answer"],
    ["paused", "Waits for Iris"],
    ["quota", "Waits for more time"],
    ["offline", "Waits for this computer"],
  ] as const)("a %s wait says why another start is unavailable", (reason, label) => {
    routines = [morningTriage];
    history = [
      {
        state: { kind: "waiting", reason },
        id: "one",
        routineId: morningTriage.id,
        botId: morningTriage.botId,
        conversationId: "conv",
        turnId: "turn",
        triggerKind: "schedule",
        triggerSummary: "Weekdays",
        scheduledFor: 1,
        manual: false,
        createdAt: 1,
        finishedAt: null,
        tainted: false,
        pushSuppressedReason: null,
      },
    ];
    renderSection();
    fireEvent.click(screen.getByText("Morning triage"));
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start now" })).toBeDisabled();
  });

  test("a Webhook can only use a call that the computer can replay", () => {
    routines = [
      {
        ...morningTriage,
        trigger: {
          kind: "webhook",
          routeId: "route",
          maskedUrl: "hidden",
          hmacAlgorithm: "sha256",
          hasHmacSecret: false,
          relayRegistered: true,
        },
      },
    ];
    const first = renderSection();
    fireEvent.click(screen.getByText("Morning triage"));
    expect(screen.getByText(/Iris only proposes a Task/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start now" })).toBeDisabled();
    first.unmount();
    replayableWebhookAt = 1;
    renderSection();
    fireEvent.click(screen.getByText("Morning triage"));
    expect(screen.getByText(/Uses the last call/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start now" })).toBeEnabled();
  });

  test("when the computer allows it, the owner can turn a failed Routine back on", () => {
    routines = [
      {
        ...morningTriage,
        enabled: false,
        disabledReason: "Turned off after five failures. Check the model.",
      },
    ];
    renderSection();
    fireEvent.click(screen.getByText("Morning triage"));
    expect(screen.getByText(/Turned off after five failures/)).toBeVisible();
    fireEvent.click(screen.getByRole("switch", { name: "Morning triage" }));
    expect(toggle.mock.calls[0]?.[0]).toMatchObject({ routineId: morningTriage.id, enabled: true });
  });

  test("Notify me about these is on until it is turned off", () => {
    routines = [morningTriage];
    renderSection();

    const notify = screen.getByRole("switch", { name: "Notify me about these" });
    expect(notify.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(notify);
    expect(setMuted).toHaveBeenCalledWith(true);
  });

  test("a routine is a row with its schedule in local time and a Switch that turns it off", () => {
    routines = [morningTriage];
    renderSection();

    expect(
      screen.queryByText("What Iris does at a set time, or when something happens."),
    ).toBeNull();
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

  test("clicking a row opens its history and Edit opens its form, and its Delete also asks first", async () => {
    const user = userEvent.setup();
    routines = [morningTriage];
    renderSection();

    await user.click(screen.getByText("Morning triage"));
    expect(screen.getByRole("heading", { name: "What happened" })).toBeVisible();
    expect(screen.getByText("Summarize open issues.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Edit\u2026" }));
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

  test("saving an edited routine keeps its UTC schedule", async () => {
    const user = userEvent.setup();
    routines = [morningTriage];
    renderSection();

    await user.click(screen.getByText("Morning triage"));
    await user.click(screen.getByRole("button", { name: "Edit\u2026" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[0]).toMatchObject({
      routineId: "routine_1",
      expectedVersion: 3,
      trigger: { kind: "schedule", scheduleKind: "cron", cron: "0 9 * * 1-5", timezone: "UTC" },
    });
  });

  test("a short interval stays editable with a correction under the field", async () => {
    const user = userEvent.setup();
    routines = [
      {
        ...morningTriage,
        enabled: false,
        disabledReason: "Edit the schedule.",
        canEnable: false,
        trigger: { kind: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      },
    ];
    renderSection();
    expect(screen.getByText("Edit the schedule.")).toBeVisible();
    expect(screen.getByRole("switch", { name: "Toggle Morning triage" })).toBeDisabled();
    await user.click(screen.getByText("Morning triage"));
    await user.click(screen.getByRole("button", { name: "Edit\u2026" }));
    expect(screen.getByText("Five minutes is the shortest. Write 5 or more.")).toBeVisible();
    const save = screen.getByRole("button", { name: "Save changes" });
    await user.click(save);
    expect(update).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Minutes"), { target: { value: "5" } });
    await user.click(save);
    expect(update.mock.calls[0]?.[0]).toMatchObject({ trigger: { intervalMs: 300_000 } });
  });

  test("a condition watches a repository and offers no other source", async () => {
    const user = userEvent.setup();
    create.mockResolvedValue({ routine: morningTriage });
    renderSection();

    await user.click(screen.getByRole("button", { name: "Add a routine" }));
    await user.click(screen.getByRole("radio", { name: "Condition" }));
    expect(screen.queryByRole("combobox", { name: "Source" })).toBeNull();
    expect(screen.queryByText("Connected service")).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Drift");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Check it.");
    await user.click(screen.getByRole("button", { name: "Create routine" }));
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      trigger: {
        kind: "condition",
        source: { sourceKind: "repository", repoPath: ".", metric: "behind_count" },
      },
    });
  });

  test("a routine that Sigo turned off says why, and editing it offers a new trigger", async () => {
    const user = userEvent.setup();
    const reason = "A condition can only watch a repository, not a service.";
    routines = [
      {
        ...morningTriage,
        trigger: null,
        canEnable: false,
        enabled: false,
        disabledReason: reason,
        version: 5,
      },
    ];
    renderSection();

    expect(screen.getByText(reason)).toBeVisible();
    const enabled = screen.getByRole<HTMLButtonElement>("switch", {
      name: "Toggle Morning triage",
    });
    expect(enabled.getAttribute("aria-checked")).toBe("false");
    expect(enabled.disabled).toBe(true);

    await user.click(screen.getByText("Morning triage"));
    await user.click(screen.getByRole("button", { name: "Edit\u2026" }));
    expect(screen.getByRole("radio", { name: "Schedule" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(update.mock.calls[0]?.[0]).toMatchObject({
      expectedVersion: 5,
      trigger: { kind: "schedule", scheduleKind: "cron" },
    });
  });

  test("Webhook signature fields explain who can start a Task before saving", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "Add a routine" }));
    await user.click(screen.getByRole("radio", { name: "Webhook" }));
    expect(screen.getByLabelText("Signature header, optional")).toBeVisible();
    expect(
      screen.getByText(
        "Without a signature, Iris only proposes a Task and you start it, because anyone who has the address can call it.",
      ),
    ).toBeVisible();
    await user.type(screen.getByLabelText("Signing secret, optional"), "example");
    expect(
      screen.getByText(/Only calls with the right signature count, and Iris may start Tasks/),
    ).toBeVisible();
  });

  test("leaving Settings loses neither the form nor an address that is shown once", async () => {
    const user = userEvent.setup();
    let answer: (saved: { routine: RoutineSummary; oneTimeWebhookUrl: string }) => void = () =>
      undefined;
    create.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const first = renderSection();
    await user.click(screen.getByRole("button", { name: "Add a routine" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Deploys");
    first.unmount();

    const second = renderSection();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveProperty("value", "Deploys");
    await user.type(screen.getByRole("textbox", { name: "Instructions" }), "Check it.");
    await user.click(screen.getByRole("button", { name: "Create routine" }));
    expect(create).toHaveBeenCalledTimes(1);
    // Another tab is in front before the computer answers.
    second.unmount();
    answer({ routine: morningTriage, oneTimeWebhookUrl: "https://api.sigo.test/hook/once" });

    const third = renderSection();
    expect(await screen.findByText("https://api.sigo.test/hook/once")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Done" }));
    third.unmount();
    renderSection();
    expect(screen.queryByText("https://api.sigo.test/hook/once")).toBeNull();
  });
});
