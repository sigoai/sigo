import type { BrowserContext, Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { fakeLark } from "../../apps/server/test/fake-lark.ts";
import { startService } from "../../apps/server/test/service.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { signInAs } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { pageUrl } from "./page-url.ts";
import { relayPort } from "./relay-port.ts";

/** A Service with Lark sign-in, a stand-in for Lark and one Workspace without a Lark app. */
export async function startLarkService(context: BrowserContext, name = "Payments") {
  const web = startAccountWebHost();
  const lark = fakeLark();
  const github = fakeGitHub();
  const port = await relayPort();
  const webOrigin = await web.ready;
  const service = await startService({
    origin: "http://127.0.0.1:" + port,
    webOrigin,
    port,
    relayPort: await relayPort(),
    outbound: (request) =>
      request.url.includes("larksuite.com") ? lark.outbound(request) : github.outbound(request),
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const id = crypto.randomUUID();
  await seedWorkspaces(db, owner, [{ id, name, key: "PAY" }]);
  // A person who closes the consent page comes back without an answer.
  const consent = { given: true };
  await context.route("https://accounts.larksuite.com/**", (route) => route.abort());
  await context.route("**/v1/lark/authorize?*", async (route) => {
    // Routes do not see where a redirect leads, so the consent page has to answer here.
    if (!consent.given) {
      await route.fulfill({ contentType: "text/html", body: "<h1>Lark asks for consent</h1>" });
      return;
    }
    const response = await route.fetch({ maxRedirects: 0 });
    const callback = new URL(lark.authorize(response.headers()["location"] ?? ""), service.origin);
    await route.fulfill({
      response,
      headers: { ...response.headers(), location: callback.href },
    });
  });
  return {
    consent,
    db,
    github,
    home: webOrigin + "/?service=" + encodeURIComponent(service.origin.origin),
    id,
    lark,
    /** The Workspace's sign-in link. This test Service is not the official one, so the link names it. */
    link: (address: string) =>
      webOrigin + "/lark/" + address + "?service=" + encodeURIComponent(service.origin.origin),
    owner,
    service,
    async dispose() {
      await service.dispose();
      await web.dispose();
    },
  };
}

export type LarkService = Awaited<ReturnType<typeof startLarkService>>;

/** Connects the company's app as the Owner and returns the open settings dialog. */
export async function connectLark(settings: Page, { home, owner, service }: LarkService) {
  await signInAs(settings, service, owner.sessionToken);
  await settings.goto(
    pageUrl(home, service, {
      kind: "tasks",
      address: "payments",
      workspaceSettings: "general",
    }),
  );
  const dialog = settings.getByRole("dialog", { name: /^Workspace settings: / });
  await dialog.getByRole("link", { name: "Lark" }).click();
  await dialog.getByLabel("App ID").fill("cli_example");
  await dialog.getByLabel("App Secret").fill("test-application-key");
  const popup = settings.waitForEvent("popup");
  await dialog.getByRole("button", { name: "Continue with Lark" }).click();
  const browser = await popup;
  await browser.getByText("Return to Workspace settings", { exact: false }).waitFor();
  await browser.close();
  await dialog.getByLabel("Company name").fill("Acme");
  return dialog;
}
