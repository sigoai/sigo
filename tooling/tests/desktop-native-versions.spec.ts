import { mkdtempSync, rmSync } from "node:fs";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
  documentShortIdFromId,
} from "../../contexts/documents/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import { signInAs } from "./account-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import type { NativeDesktopClient } from "./desktop-native-fixture.ts";
import {
  skipWithoutDesktop,
  startDesktopWorkspace,
  type Stops,
} from "./desktop-native-workspace-fixture.ts";

async function click(client: NativeDesktopClient, label: string) {
  const point = async () =>
    client.webviewEval(`(()=>{
      const label = ${JSON.stringify(label)};
      const controls = document.querySelectorAll('button, input, [role="menuitem"]');
      const element = [...controls].find(el => el.getBoundingClientRect().width && (
        el.getAttribute("aria-label") === label || el.textContent.trim() === label ||
        el.title.startsWith(label + ",") || (label === "wrote," && el.textContent.includes(label))
      ));
      if (!element) return null;
      element.scrollIntoView({block: "nearest"});
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      return element.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
    })()`);
  const location = z.object({ x: z.number(), y: z.number() });
  let place: unknown;
  await expect
    .poll(
      async () => {
        place = await point();
        return place;
      },
      { message: label },
    )
    .toBeTruthy();
  expect(await client.call("test.window.clickWebPage", location.parse(place))).toEqual({
    clicked: true,
  });
}

for (const { editor, actions, parameter } of [
  { editor: "Description", actions: "More actions", parameter: "task" },
  { editor: "Document body", actions: "wrote,", parameter: "document" },
  { editor: "Project brief editor", actions: "Project actions", parameter: "project" },
]) {
  test(`Earlier versions in ${editor} @desktop-native`, async ({ page }) => {
    skipWithoutDesktop();
    const root = mkdtempSync("/tmp/sigo-versions-");
    const stops: Stops = [() => rmSync(root, { recursive: true, force: true })];
    try {
      const { desktop, workspace, site, mutate } = await startDesktopWorkspace(root, stops);
      const d1 = await site.service.d1();
      const member = await createTestAccount(d1, { name: "Mei" });
      await addWorkspaceMember(d1, workspace.id, member, { role: "member" });
      const title = "Checkout";
      let slug = "PAY-1";
      if (parameter === "document") {
        const id = createDocumentId();
        await mutate(CREATE_DOCUMENT_MUTATION, { id, title });
        slug = "checkout-" + documentShortIdFromId(id);
      } else if (parameter === "project") {
        const projectId = crypto.randomUUID();
        await mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: title, status: "planned" });
        slug = projectId;
      } else await mutate(CREATE_TASK_MUTATION, { id: "pay-click", title });
      const route = `/?workspaces=${workspace.id}&${parameter}=${slug}`;
      const url = new URL(route, site.webOrigin);
      url.searchParams.set("service", site.service.origin.origin);
      await signInAs(page, site.service, member.sessionToken);
      await page.goto(url.href);
      const body = page.getByRole("textbox", { name: editor });
      await page.getByRole("button", { name: actions === "wrote," ? /wrote,/ : actions }).click();
      await page
        .getByRole(parameter === "document" ? "button" : "menuitem", {
          name: "Earlier versions",
          exact: true,
        })
        .click();
      await body.fill("Alpha", { timeout: 15_000 });
      const panel = page.getByRole("complementary", { name: "Earlier versions" });
      await panel
        .getByRole("listitem")
        .first()
        .getByRole("button", { name: "Name this version" })
        .click();
      await panel.getByRole("textbox").fill("Initial");
      await panel.getByRole("textbox").press("Enter");
      await expect(panel).toContainText("Initial");
      await body.fill("Beta");
      const { client } = desktop;
      await client.webviewOpenTab({ tabId: parameter, title, route });
      const text = () => client.webviewEval("document.body.innerText");
      await expect(async () => {
        expect(await text()).toContain("Beta");
      }).toPass({ timeout: 30_000 });
      await click(client, actions);
      await click(client, "Earlier versions");
      await expect.poll(text).toContain("Initial");
      // Wait for the live brief and the action menu to finish handing back focus.
      await expect
        .poll(() =>
          client.webviewEval(
            `document.querySelector('[role="textbox"][aria-label="${editor}"]')?.textContent ?? ""`,
          ),
        )
        .toContain("Beta");
      await expect
        .poll(() =>
          client.webviewEval(`document.querySelectorAll('[role="menu"],[role="dialog"]').length`),
        )
        .toBe(0);
      await click(client, "Name this version");

      await expect
        .poll(() => client.webviewEval('document.activeElement.getAttribute("aria-label")'))
        .toBe("Name of this version");
      await client.call("test.window.composeInWebPage", { text: "Review", composing: false });
      await client.call("test.window.keyDown", {
        windowPaneId: (await client.layoutSnapshot()).focusedPaneId,
        expectedPaneId: "webview",
        text: "\r",
        keyCode: 36,
        command: false,
      });
      await expect(panel).toContainText("Review");
      await body.fill("Gamma");
      await expect.poll(text).toContain("Gamma");
      await click(client, "Review");
      const preview = (tag: string) =>
        client.webviewEval(
          `[...document.querySelectorAll('[aria-label="Version preview"][contenteditable="false"] ${tag}')].map(el => el.textContent).join("")`,
        );
      await expect.poll(text).toContain("Restore this version");
      await expect.poll(() => preview("ins")).toContain("Beta");
      await expect.poll(() => preview("del")).toContain("Alpha");
      await client.windowScreenshot({ path: test.info().outputPath(parameter + ".png") });
      await click(client, "Restore this version");
      await expect(body).toHaveText("Beta");
      await click(client, "Undo");
      await expect(body).toHaveText("Gamma");
      await expect.poll(text).toContain("Gamma");
    } finally {
      await cleanUp(...stops);
    }
  });
}
