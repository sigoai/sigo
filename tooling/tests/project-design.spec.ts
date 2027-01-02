import { expect, test, type Browser, type Page } from "@playwright/test";

import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  ADD_OUTCOME_MUTATION,
  CREATE_PROJECT_MUTATION,
  MARK_MET_MUTATION,
} from "../../contexts/workspaces/src/contract.ts";
import {
  projectRow,
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

async function seedDesignProjects(fixture: ProjectAcceptance) {
  const projects = [
    {
      name: "Instant payouts",
      summary: "Merchants get their money the same day",
      icon: "bolt",
      color: "tile-3",
      status: "in_progress",
      targetDate: "2024-12-18",
      leadAccountId: fixture.member.accountId,
      outcomes: ["Transfers settle", "Fees are shown", "Receipts arrive"],
    },
    {
      name: "Payments v2",
      summary: "All card payments settle through the new ledger. No payment is booked twice.",
      icon: "card",
      color: "tile-1",
      status: "in_progress",
      targetDate: "2040-01-16",
      outcomes: ["Card payments settle", "3DS2 challenges work", "The old gateway is retired"],
    },
    {
      name: "Fraud rules",
      summary: "Risk analysts change a rule without a release",
      icon: "shield",
      color: "tile-4",
      status: "planned",
      targetDate: "2040-02-27",
    },
    {
      name: "Invoice archive",
      color: "tile-2",
      status: "planned",
      leadAccountId: fixture.member.accountId,
    },
    {
      name: "Merchant onboarding",
      summary: "Waits for the contract with the identity check",
      icon: "flag",
      color: "tile-2",
      status: "paused",
      targetDate: "2040-03-13",
    },
    {
      name: "Webhook queue",
      summary: "No webhook is lost when a server restarts",
      color: "tile-1",
      status: "completed",
      targetDate: "2026-12-11",
      outcomes: ["Events survive a restart", "Retries are safe"],
    },
  ];
  for (const { outcomes, ...project } of projects) {
    const projectId = crypto.randomUUID();
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: { id: projectId, ...project },
    });
    for (const sentence of outcomes ?? []) {
      const outcome = { id: crypto.randomUUID(), projectId };
      await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: ADD_OUTCOME_MUTATION,
        payload: { ...outcome, sentence },
      });
      if (project.status === "completed") {
        await fixture.client.mutate({
          mutationId: crypto.randomUUID(),
          type: MARK_MET_MUTATION,
          payload: outcome,
        });
      }
    }
    if (project.name === "Payments v2") {
      await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: {
          id: crypto.randomUUID(),
          title: "Check settlement",
          statusId: "status_accepted",
          projectId,
        },
      });
    }
  }
}

async function captureNewProject(page: Page) {
  const shot = (state: string) =>
    captureProjectDesign(
      page,
      "web",
      "DeskProjectHome",
      {
        state,
        width: "wide",
        text: "100",
        pinned: "false",
      },
      undefined,
      { includeTaskToast: true },
    );
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const goal = page.getByRole("textbox", { name: "What should be true when it is done?" });
  await expect(goal).toBeFocused();
  await goal.fill("Shops can take card payments on an iPhone, without a reader");
  await shot("newNoBot");
  await goal.press("Enter");
  const name = page.getByRole("textbox", { name: "Project name", exact: true });
  await expect(name).toBeFocused();
  await shot("made");
  await name.fill("Tap to Pay");
  await name.press("Enter");
  await expect(page.getByRole("heading", { name: "Tap to Pay", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Lead: Mei" })).toBeVisible();
  await page.getByRole("button", { name: "Add outcome", exact: true }).click();
  const outcome = page.getByRole("textbox", { name: "Outcome", exact: true });
  await outcome.fill("A shop can take a card payment by holding the card to the iPhone");
  await outcome.press("Enter");
  await expect(page.getByText("0 of 1 outcomes met")).toBeVisible();
  await page.getByRole("link", { name: "All Projects", exact: true }).click();
}

async function captureProjectDesignStates(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const page = await fixture.openMember();
    const shot = (state: string, target = page) =>
      captureProjectDesign(target, platform, "DeskProjectList", { state });
    const bar = (primary: boolean, guest: boolean, target = page) =>
      captureProjectDesign(
        target.locator('[data-slot="workspace-top-bar"]'),
        platform,
        "DeskWorkspaceBar",
        {
          tab: "projects",
          menu: "closed",
          workspace: "payments",
          primary: String(primary),
          guest: String(guest),
          offline: "false",
        },
      );
    await expect(page.getByRole("heading", { name: "What are you working toward?" })).toBeVisible();
    await shot("empty");
    await seedDesignProjects(fixture);
    const payments = projectRow(page, "Payments v2");
    await expect(payments).toContainText("All card payments settle through the new ledger.");
    await expect(payments).not.toContainText("No payment is booked twice.");
    await expect(payments).toContainText("0 of 3 outcomes met");
    await expect(payments.getByRole("img", { name: "Lead: Leen" })).toBeVisible();
    await expect(payments.locator("time")).toHaveText("Jan 16");
    await expect(projectRow(page, "Fraud rules")).toContainText("No outcomes yet");
    await expect(page.locator('[data-slot="project-list"]')).not.toContainText(/Needs you|Working/);
    await expect(page.getByRole("region", { name: "Backlog" })).toHaveCount(0);
    await expect(page.locator('[data-slot="project-row"]')).toHaveCount(5);
    await shot("list");
    await captureProjectDesign(page, platform, "DeskProjectList", { state: "list" }, ["small"]);
    await bar(true, false);
    const closed = page.getByRole("button", { name: "Show 1 finished", exact: true });
    await expect(projectRow(page, "Webhook queue")).toHaveCount(0);
    await closed.click();
    await expect(projectRow(page, "Webhook queue")).toContainText("2 of 2 outcomes met");
    await shot("closed");
    await page.getByRole("button", { name: "Hide finished", exact: true }).click();
    await expect(projectRow(page, "Webhook queue")).toHaveCount(0);
    await projectRow(page, "Payments v2").getByRole("link").click();
    await expect(page.getByRole("heading", { name: "Payments v2", exact: true })).toBeVisible();
    await bar(false, false);
    await page.getByRole("link", { name: "All Projects", exact: true }).click();
    const guest = await fixture.openGuest();
    await expect(projectRow(guest, "Payments v2")).toBeVisible();
    await expect(guest.getByRole("button", { name: "New Project", exact: true })).toHaveCount(0);
    await shot("guest", guest);
    await bar(true, true, guest);
    await projectRow(guest, "Payments v2").getByRole("link").click();
    await expect(guest.getByRole("heading", { name: "Payments v2", exact: true })).toBeVisible();
    await bar(false, true, guest);
    await captureNewProject(page);
  } finally {
    await fixture.dispose();
  }
}

test("Projects list and creation design states", async ({ browser }) => {
  test.setTimeout(120_000);
  await captureProjectDesignStates(browser, "web");
});
