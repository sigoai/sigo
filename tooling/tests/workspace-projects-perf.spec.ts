import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { z } from "zod";

import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import { LANES, requirePerfLane } from "./perf-lane.ts";
import {
  projectNameField,
  projectRow,
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { openTaskFilter } from "./task-toolbar.ts";

const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";
const projectName = "Acceptance payments";
const searchToken = "unique-quasar-settlement";
const taskCount = 10_000;
const projectCount = 50;

interface VisibleState {
  selector: string;
  contains?: string;
}

async function armFrameProbe(
  page: Page,
  visibleState: VisibleState[],
  hiddenState: VisibleState[] = [],
) {
  await page.evaluate(
    ({ visibleState, hiddenState }) => {
      Reflect.set(window, "projectFrameFinish", null);
      const matches = (item: VisibleState) =>
        Array.from(document.querySelectorAll(item.selector)).some(
          (element) =>
            element.checkVisibility({ visibilityProperty: true }) &&
            (item.contains === undefined || element.textContent?.includes(item.contains)),
        );
      const qualifies = () => visibleState.every(matches) && !hiddenState.some(matches);
      if (qualifies()) throw new Error("Target frame was already visible before the action.");
      const deadline = performance.now() + 10_000;
      function sampleFrame() {
        if (qualifies()) {
          Reflect.set(window, "projectFrameFinish", performance.timeOrigin + performance.now());
        } else if (performance.now() < deadline) requestAnimationFrame(sampleFrame);
      }
      requestAnimationFrame(sampleFrame);
    },
    { visibleState, hiddenState },
  );
}

async function armEventClock(action: Locator, type: "click" | "input" | "keydown") {
  await action.evaluate((element, type) => {
    Reflect.set(window, "projectEventStart", null);
    const capture = (event: Event) => {
      if (!event.isTrusted || !event.composedPath().includes(element)) return;
      if (event instanceof KeyboardEvent && event.key !== "Enter") return;
      Reflect.set(window, "projectEventStart", performance.timeOrigin + performance.now());
      window.removeEventListener(type, capture, true);
    };
    window.addEventListener(type, capture, true);
  }, type);
}

async function measure(
  label: string,
  sender: Page,
  receiver: Page,
  samples: Record<string, number>,
) {
  const frame = await receiver.waitForFunction(
    () => {
      const finish: unknown = Reflect.get(window, "projectFrameFinish");
      return typeof finish === "number" ? finish : false;
    },
    undefined,
    { timeout: 10_000 },
  );
  const finish = await frame.jsonValue();
  const start: unknown = await sender.evaluate(() => Reflect.get(window, "projectEventStart"));
  expect(typeof finish).toBe("number");
  expect(typeof start).toBe("number");
  if (typeof finish !== "number" || typeof start !== "number")
    throw new Error("Missing renderer timestamp.");
  const duration = finish - start;
  expect(duration).toBeGreaterThanOrEqual(0);
  samples[label] = duration;
}

async function seed(fixture: ProjectAcceptance) {
  const projectId = crypto.randomUUID();
  for (let index = 0; index < projectCount; index += 1) {
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: {
        id: index === 0 ? projectId : crypto.randomUUID(),
        name: index === 0 ? projectName : `Seed project ${index}`,
        ...(index === 0 && { summary: searchToken }),
        status: index % 2 === 0 ? "planned" : "paused",
      },
    });
  }
  const response = await fixture.service.fetch("/__test/seed-tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workspaceId: fixture.workspace.id,
      count: taskCount,
      ownerAccountIds: [fixture.owner.accountId, fixture.member.accountId],
      projectId,
    }),
  });
  expect(response.status).toBe(200);
  expect(z.object({ seeded: z.number() }).parse(await response.json()).seeded).toBe(taskCount);
}

async function verifyProjectPerformance(
  browser: Browser,
  platform: ProjectPlatform,
  perf: boolean,
  info: TestInfo,
) {
  const fixture = await startProjectAcceptance(browser, platform, { bulkTasksHost: true });
  const samples: Record<string, number> = {};
  try {
    await seed(fixture);
    const page = await fixture.openMember();
    const workspaceTabs = page.getByRole("tablist", { name: "Payments tabs" });
    const projectsTab = workspaceTabs.getByRole("tab", { name: "Projects", exact: true });
    await expect(page.locator('[data-slot="project-row"]')).toHaveCount(projectCount, {
      timeout: 30_000,
    });
    // Let the first browser finish loading the large snapshot before the peer signs in.
    const peer = await fixture.openOwner();
    const peerProject = projectRow(peer, projectName);
    const retry = peer.getByRole("button", { name: "Retry", exact: true });
    await expect(peerProject.or(retry)).toBeVisible({ timeout: 30_000 });
    if (await retry.isVisible()) await retry.click();
    await expect(peerProject).toBeVisible({ timeout: 60_000 });
    await workspaceTabs.getByRole("tab", { name: "Tasks", exact: true }).click();
    const taskCountVisible = (count: string) => page.getByText(new RegExp(`^${count} open$`));
    await expect(taskCountVisible("7,?000")).toBeVisible();

    const filters = page.locator('[data-slot="task-list-toolbar"]');
    await openTaskFilter(page, "Project");
    const projectFilter = page.getByRole("menuitemradio", {
      name: new RegExp(`^${projectName}(?:\\s|$)`),
    });
    if (perf) {
      await armFrameProbe(page, [
        { selector: '[aria-label="Payments Tasks"]', contains: "4000 open" },
      ]);
      await armEventClock(projectFilter, "click");
    }
    await projectFilter.click();
    if (perf) await measure("projectFilter", page, page, samples);
    await expect(taskCountVisible("4,?000")).toBeVisible();
    await page.keyboard.press("Escape");

    await filters.getByRole("button", { name: "Clear the Project filter", exact: true }).click();
    await expect(taskCountVisible("7,?000")).toBeVisible();
    await filters.getByRole("button", { name: "Display", exact: true }).click();
    const groupByProject = page.getByRole("menuitemradio", { name: "Project", exact: true });
    if (perf) {
      await armFrameProbe(page, [
        { selector: '[data-slot="task-project-group"]', contains: "Acceptance payments5000" },
      ]);
      await armEventClock(groupByProject, "click");
    }
    await groupByProject.click();
    if (perf) await measure("taskGroupByProject", page, page, samples);
    await expect(page.getByRole("heading", { name: "Acceptance payments 5000" })).toBeVisible();
    await page.keyboard.press("Escape");

    const planned = page.getByRole("region", { name: "Planned", exact: true });
    if (perf) {
      await armFrameProbe(
        page,
        [
          {
            selector: 'section[aria-label="Planned"] [data-slot="project-row"]',
            contains: projectName,
          },
          {
            selector: 'section[aria-label="Paused"] [data-slot="project-row"]',
            contains: "Seed project 1",
          },
        ],
        [
          {
            selector: 'section[aria-label="Paused"] [data-slot="project-row"]',
            contains: projectName,
          },
        ],
      );
      await armEventClock(projectsTab, "click");
    }
    await projectsTab.click();
    if (perf) await measure("projectStatusGrouping", page, page, samples);
    await expect(planned.getByRole("link", { name: new RegExp(projectName) })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Paused", exact: true }).getByRole("listitem"),
    ).toHaveCount(25);

    await page.keyboard.press(OPEN_PALETTE);
    const search = page.getByRole("dialog", { name: "Command palette" }).getByRole("combobox");
    const candidate = page.getByRole("option", { name: new RegExp(`^${projectName}(?:\\s|$)`) });
    await search.fill("seed project");
    await expect(page.getByRole("option", { name: /^Seed project/ }).first()).toBeVisible();
    await expect(candidate).toHaveCount(0);
    if (perf) {
      await armFrameProbe(
        page,
        [
          {
            selector: '[role="option"][data-kind="project"] [data-slot="palette-title"]',
            contains: projectName,
          },
        ],
        [
          {
            selector: '[role="option"][data-kind="project"] [data-slot="palette-title"]',
            contains: "Seed project",
          },
        ],
      );
      await armEventClock(search, "input");
    }
    await search.fill(searchToken);
    if (perf) await measure("projectSearch", page, page, samples);
    await expect(candidate).toBeVisible();
    await expect(page.getByRole("option", { name: /^Seed project/ })).toHaveCount(0);
    await candidate.click();

    const replacement = "Acceptance payments refresh";
    await peerProject.getByRole("link").click();
    const heading = (target: Page, name: string) =>
      target.getByRole("heading", { name, exact: true });
    await expect(heading(peer, projectName)).toBeVisible();
    await page
      .getByRole("button", { name: `Edit Project name: ${projectName}`, exact: true })
      .click();
    const field = projectNameField(page);
    await field.fill(replacement);
    if (perf) {
      await armFrameProbe(
        peer,
        [{ selector: `h1[aria-label="${replacement}"]` }],
        [{ selector: `h1[aria-label="${projectName}"]` }],
      );
      await armEventClock(field, "keydown");
    }
    const peerDocument = await peer.evaluate(() => performance.timeOrigin);
    await field.press("Enter");
    if (perf) await measure("onlineRename", page, peer, samples);
    await expect(heading(page, replacement)).toBeVisible();
    await expect(heading(peer, replacement)).toBeVisible();
    expect(await peer.evaluate(() => performance.timeOrigin)).toBe(peerDocument);
    if (perf) {
      for (const [name, elapsed] of Object.entries(samples)) {
        expect
          .soft(elapsed, `${name} milliseconds`)
          .toBeLessThanOrEqual(name === "onlineRename" ? 1000 : 50);
      }
    }
  } finally {
    const evidence = { platform, perf, projectCount, taskCount, samples, ...fixture.environment };
    await info.attach("Project performance", {
      body: JSON.stringify(evidence, null, 2),
      contentType: "application/json",
    });
    if (perf) console.log(JSON.stringify(evidence));
    await fixture.dispose();
  }
}

for (const { perf, tag } of LANES) {
  test(`Project filtering, grouping, search and online sync${tag}`, async ({ browser }, info) => {
    requirePerfLane(perf);
    test.setTimeout(240_000);
    await verifyProjectPerformance(browser, "web", perf, info);
  });
}
