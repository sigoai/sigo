import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test("compiled Web links open the exact Workspace, Task, Document, and Project without a linked Computer", async ({
  page,
}) => {
  test.skip(
    process.platform !== "darwin" && process.platform !== "linux",
    "Requires the macOS or Linux browser launcher.",
  );
  test.setTimeout(90_000);
  await page.emulateMedia({ colorScheme: "light" });
  const root = mkdtempSync("/tmp/sigo-web-links-");
  const site = await startAccountSite();
  try {
    const opened = join(root, "opened");

    const { service } = site;
    const account = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Operations",
        key: "OPS",
        address: "operations",
        color: "tile-1",
      }),
    });
    expect(response.status).toBe(201);
    const workspace = workspaceSchema.parse(await response.json());
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "CLI Web links", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const env = {
      HOME: root,
      PATH: process.env.PATH,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE: "OPS",
      SIGO_TEST_OPENED: opened,
    };
    const command = (args: string[], input = "") => {
      const result = runSigoCapture(env, [...args, "--json"], input);
      expect(result.code, result.output).toBe(0);
      expect(result.output).not.toContain(token);
      return JSON.parse(result.stdout);
    };
    const createdTask = command(["task", "create", "Follow through"]);
    const task = z.object({ task: z.object({ identifier: z.string() }) }).parse(createdTask).task;
    const createdDocument = command(["document", "create", "Field guide"]);
    const document = z
      .object({
        id: z.uuid(),
        document: z.object({ shortId: z.string() }),
      })
      .parse(createdDocument);
    command(
      ["document", "edit", document.id, "--stdin"],
      "## Recovery steps\n\nStart with a backup.",
    );
    const createdProject = command([
      "project",
      "create",
      "12345678-1234-4234-8234",
      "--summary",
      "Update the fleet",
    ]);
    const project = z
      .object({ project: z.object({ id: z.uuid(), shortId: z.string() }) })
      .parse(createdProject).project;

    await signInAs(page, service, account.sessionToken);
    const openResource = async (args: string[], path: string) => {
      const output = command([...args, "--web"]);
      const url = new URL(
        z.object({ type: z.literal("web_open"), url: z.url() }).parse(output).url,
      );
      expect(readFileSync(opened, "utf8")).toBe(`${url.href}\n`);
      rmSync(opened);
      expect(url.origin).toBe(site.webOrigin);
      expect(url.pathname).toBe(path);
      expect([...url.searchParams]).toEqual([["service", service.origin.origin]]);
      await page.goto(url.href);
    };

    await openResource(["workspace", "view", "OPS"], "/operations/tasks");
    await expect(page.getByRole("link", { name: "Follow through" })).toBeVisible();
    await openResource(["task", "view", task.identifier], `/operations/tasks/${task.identifier}`);
    await expect(page.getByRole("heading", { name: "Follow through" })).toBeVisible();
    const documentReference = `field-guide-${document.document.shortId}`;
    await openResource(
      ["document", "view", "Field guide"],
      `/operations/documents/${documentReference}`,
    );
    await expect(page.getByRole("textbox", { name: "Document title" })).toHaveText("Field guide");
    await expect(page.getByRole("heading", { name: "Recovery steps" })).toBeVisible();
    const projectReference = `project-12345678-1234-4234-8234-${project.shortId}`;
    const projectPath = `/operations/projects/${projectReference}`;
    await openResource(["project", "view", "12345678-1234-4234-8234"], projectPath);
    await expect(page.getByRole("heading", { name: "12345678-1234-4234-8234" })).toBeVisible();
    await expect(page.getByText("Update the fleet")).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === projectPath);
    await page.getByRole("link", { name: "All Projects", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+Shift+K");
    const commands = page.getByRole("dialog", { name: "Command palette" });
    await commands.getByRole("combobox").fill("Update the fleet");
    await commands.getByRole("option", { name: "12345678-1234-4234-8234" }).click();
    await expect(page).toHaveURL((url) => url.pathname === projectPath);
    const renamedWorkspace = await service.fetch(`/v1/workspaces/${workspace.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ version: workspace.version, key: "FLOW" }),
    });
    expect(renamedWorkspace.status).toBe(200);
    const oldUrl = new URL(page.url());
    oldUrl.pathname = `/OPERATIONS/projects/retired-project-slug-${project.shortId}`;
    await page.goto(oldUrl.href);
    await expect(page.getByRole("heading", { name: "12345678-1234-4234-8234" })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === projectPath);
    oldUrl.pathname = `/operations/projects/${project.id}`;
    await page.goto(oldUrl.href);
    await expect(page).toHaveURL((url) => url.pathname === projectPath);
    const other = await createTestAccount(await service.d1());
    const stranger = await page.context().browser()?.newContext();
    if (!stranger) throw new Error("Browser context is unavailable.");
    try {
      const outside = await stranger.newPage();
      await signInAs(outside, service, other.sessionToken);
      await outside.goto(page.url());
      await expect(outside.getByRole("heading", { name: "12345678-1234-4234-8234" })).toHaveCount(
        0,
      );
      await expect(outside.getByText("Update the fleet")).toHaveCount(0);
      await expect(outside.getByText("Request access", { exact: false }).first()).toBeVisible();
    } finally {
      await stranger.close();
    }
  } finally {
    await site.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
