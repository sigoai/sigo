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

const projects = [
  {
    name: "Instant payouts",
    summary: "Same-day payouts for verified merchants",
    icon: "bolt",
    color: "tile-2",
    status: "in_progress",
    targetDate: "2024-12-05",
    tasks: [7, 9],
    repositories: ["github.com/acme/ledger"],
  },
  {
    name: "Payments v2",
    summary: "Move card checkout to the new ledger and 3DS2",
    icon: "card",
    color: "tile-1",
    status: "in_progress",
    targetDate: "2026-12-19",
    tasks: [12, 18],
    repositories: ["github.com/acme/pay", "github.com/acme/web"],
  },
  {
    name: "Fraud rules engine",
    summary: "Let risk analysts write rules without a deploy",
    icon: "shield",
    color: "tile-4",
    status: "in_progress",
    targetDate: "2040-01-16",
    tasks: [3, 14],
    repositories: ["github.com/acme/ledger-sdk"],
  },
  {
    name: "Multi-currency wallets",
    summary: "Hold balances in EUR, GBP and JPY",
    icon: "globe",
    color: "tile-2",
    status: "planned",
    targetDate: "2040-02-27",
    tasks: [0, 6],
    repositories: ["github.com/acme/web"],
  },
  {
    name: "Invoice PDFs",
    summary: "",
    icon: "receipt",
    color: "tile-4",
    status: "planned",
    tasks: [0, 2],
  },
  {
    name: "Receipt attachments",
    summary: "Attach itemized receipts to payouts",
    icon: "receipt",
    color: "tile-2",
    status: "planned",
    tasks: [0, 3],
  },
  {
    name: "Merchant onboarding revamp",
    summary: "Waiting on the new KYC vendor contract",
    icon: "flag",
    color: "tile-2",
    status: "paused",
    targetDate: "2040-03-13",
    tasks: [4, 11],
  },
  {
    name: "Apple Pay",
    summary: "Completed Nov 28",
    icon: "card",
    color: "tile-1",
    status: "completed",
    targetDate: "2026-11-28",
    tasks: [10, 10],
  },
  {
    name: "Legacy ledger export",
    summary: "Canceled Nov 3",
    icon: "receipt",
    color: "tile-3",
    status: "canceled",
    tasks: [1, 4],
  },
] as const;

async function seedDesignProjects(fixture: ProjectAcceptance) {
  for (const {
    tasks: [complete, total],
    ...project
  } of projects) {
    const projectId = crypto.randomUUID();
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: { id: projectId, ...project },
    });
    if (project.name === "Payments v2") {
      for (const sentence of [
        "Card payments settle",
        "3DS2 challenges work",
        "The old gateway is retired",
      ]) {
        const outcome = { id: crypto.randomUUID(), projectId };
        await fixture.client.mutate({
          mutationId: crypto.randomUUID(),
          type: ADD_OUTCOME_MUTATION,
          payload: { ...outcome, sentence },
        });
        if (sentence !== "The old gateway is retired") {
          await fixture.client.mutate({
            mutationId: crypto.randomUUID(),
            type: MARK_MET_MUTATION,
            payload: outcome,
          });
        }
      }
    }
    for (let index = 0; index < total; index += 1) {
      await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: {
          id: crypto.randomUUID(),
          title: `${project.name} Task ${index + 1}`,
          statusId: index < complete ? "status_accepted" : "status_planned",
          projectId,
        },
      });
    }
  }
}

async function captureNewProject(page: Page, platform: ProjectPlatform) {
  const shot = (state: string) => captureProjectDesign(page, platform, "DeskNewProject", { state });
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Project" });
  const name = dialog.getByRole("textbox", { name: "Project name", exact: true });
  await expect(name).toBeFocused();
  await shot("default");
  await name.fill("Payments v2");
  await dialog
    .getByRole("textbox", { name: "Summary", exact: true })
    .fill("Move card checkout to the new ledger and 3DS2");
  await dialog.getByRole("button", { name: /^Write a brief/ }).click();
  await dialog
    .getByRole("textbox", { name: "Brief", exact: true })
    .fill(
      "Move card checkout to the new ledger, support 3DS2 challenges, and retire the legacy payment gateway.",
    );
  const repo = dialog.getByRole("textbox", { name: "Repository remote" });
  await repo.fill("https://github.com/acme/pay.git");
  await repo.press("Enter");
  await repo.fill("acme/led");
  await expect(
    dialog.getByRole("button", { name: "github.com/acme/ledger", exact: true }),
  ).toBeVisible();
  await shot("repository-suggestions");
  await repo.fill("git@github.com:acme/ledger.git");
  await repo.press("Enter");
  await shot("filled");
  await dialog.getByRole("button", { name: "Project icon and color" }).click();
  await expect(page.getByRole("button", { name: "Card", exact: true })).toBeVisible();
  await shot("appearance-picker");
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
}

async function captureProjectDesignStates(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const page = await fixture.openMember();
    const shot = (state: string) =>
      captureProjectDesign(page, platform, "DeskProjectList", { state });
    const bar = (primary: boolean, guest: boolean) =>
      captureProjectDesign(
        page.locator('[data-slot="workspace-top-bar"]'),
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
    await expect(projectRow(page, "Payments v2")).toContainText("67%");
    await expect(page.locator('[data-slot="project-row"]')).toHaveCount(7);
    await shot("list");
    await bar(true, false);
    const closed = page.getByRole("button", { name: /^Closed/ });
    await closed.click();
    await expect(projectRow(page, "Apple Pay")).toBeVisible();
    await shot("closed");
    await closed.click();
    await captureNewProject(page, platform);
    await projectRow(page, "Payments v2").getByRole("link").click();
    await expect(page.getByRole("heading", { name: "Payments v2", exact: true })).toBeVisible();
    await bar(false, false);
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await fixture.demoteMember();
    await expect(page.getByRole("button", { name: "New Project", exact: true })).toHaveCount(0);
    await expect(projectRow(page, "Payments v2")).toBeVisible();
    await shot("guest");
    await bar(true, true);
    await bar(false, true);
  } finally {
    await fixture.dispose();
  }
}

test("Projects list and creation design states", async ({ browser }) => {
  test.setTimeout(120_000);
  await captureProjectDesignStates(browser, "web");
});
