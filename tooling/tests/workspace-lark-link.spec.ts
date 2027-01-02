import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { connectLark, startLarkService } from "./lark-fixture.ts";

test.use({ deviceScaleFactor: 2 });

test("A sign-in link takes a colleague through Lark into the Workspace", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  const setup = await startLarkService(context);
  const { consent, lark, service } = setup;
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const settings = await context.newPage();
    const dialog = await connectLark(settings, setup);
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await dialog.getByRole("button", { name: "Copy link" }).click();
    await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    const copied = () => settings.evaluate(() => navigator.clipboard.readText());
    expect(await copied()).toBe(setup.link("payments"));
    await recordDesignShot(dialog, {
      board: "DeskLarkSetup",
      state: { platform: "web", state: "linkCopied" },
      theme: "light",
    });
    await dialog.getByRole("button", { name: "Copy homepage URL" }).click();
    await expect
      .poll(copied)
      .toBe(setup.link("payments") + "&lk_jump_to_browser=true&lk_mobile_jump_to_browser=true");
    await settings.evaluate(() => localStorage.clear());
    await settings.close();

    // The first visit goes to Lark by itself. Coming back without an answer waits for a press.
    lark.setUser("ou_colleague");
    consent.given = false;
    await page.goto(setup.link("payments"));
    await expect(page.getByRole("heading", { name: "Lark asks for consent" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Sign in to Payments" })).toBeVisible();
    await expect(page.getByText("Sign-in is not finished.", { exact: false })).toBeVisible();
    await recordDesignShot(page, {
      board: "WebLarkLogin",
      state: { state: "unfinished" },
      theme: "light",
    });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sign in to Payments" })).toBeVisible();
    await page.getByRole("button", { name: "Other ways to sign in" }).click();
    await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
    // A new visit is a new start.
    await page.goto(setup.link("payments"));
    await expect(page.getByRole("heading", { name: "Lark asks for consent" })).toBeVisible();
    await page.goBack();
    consent.given = true;
    await page.getByRole("button", { name: "Continue with Lark" }).click();
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    const opened = new RegExp("workspaces=" + setup.id);
    await expect(page).toHaveURL(opened);
    await expect(page.getByRole("heading", { name: "You need access" })).toBeHidden();

    // A Member who is signed in skips Lark.
    consent.given = false;
    await page.goto(setup.link("payments"));
    await expect(page).toHaveURL(opened);

    // Signed out, the sign-in page goes to Lark in one press.
    consent.given = true;
    await page.evaluate(
      (key) => localStorage.removeItem(key),
      "sigo-account:" + service.origin.origin,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(setup.home);
    await expect(page.getByText("Lark signs you in to Payments.")).toBeVisible();
    await recordDesignShot(page, {
      board: "WebLarkLogin",
      state: { state: "returning" },
      theme: "light",
    });
    await page.getByRole("button", { name: "Continue with Lark" }).click();
    await expect(page).toHaveURL(opened);
  } finally {
    await setup.dispose();
  }
});

test("A sign-in link links Lark to the Account that is already signed in", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  const setup = await startLarkService(context);
  const { db, lark, service } = setup;
  try {
    const settings = await context.newPage();
    const dialog = await connectLark(settings, setup);
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await expect(dialog.getByText(setup.link("payments"))).toBeVisible();
    await settings.evaluate(() => localStorage.clear());
    await settings.close();

    lark.setUser("ou_colleague");
    const colleague = await createTestAccount(db);
    await signInAs(page, service, colleague.sessionToken);
    await page.goto(setup.link("payments"));
    await expect(page.getByRole("heading", { name: "Continue to Payments" })).toBeVisible();
    await expect(page.getByText("You are signed in as", { exact: false })).toBeVisible();
    await recordDesignShot(page, {
      board: "WebLarkLogin",
      state: { state: "signedIn" },
      theme: "light",
    });
    await page.getByRole("button", { name: "Continue with Lark" }).click();
    await expect(page).toHaveURL(new RegExp("workspaces=" + setup.id));
    await expect(page.getByRole("heading", { name: "You need access" })).toBeHidden();
    await expect(page.getByRole("heading", { name: "Continue to Payments" })).toBeHidden();

    // Cancelling a question keeps the Account that is signed in.
    const other = await createTestAccount(db);
    await signInAs(page, service, other.sessionToken);
    await page.goto(setup.link("payments"));
    await page.getByRole("button", { name: "Continue with Lark" }).click();
    await expect(page.getByRole("heading", { name: "Lark is already linked" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("heading", { name: "Continue to Payments" })).toBeVisible();

    // A corrected name opens that link, still with the same Account.
    await page.goto(setup.link("paymens"));
    const unknown = page.getByText("Sigo could not find this Workspace.", { exact: false });
    await expect(unknown).toBeVisible();
    await expect(page.getByLabel("Workspace name")).toHaveValue("paymens");
    await page.getByLabel("Workspace name").fill("payments");
    await page.getByRole("button", { name: "Continue with Lark" }).click();
    await expect(page.getByRole("heading", { name: "Continue to Payments" })).toBeVisible();

    // Signed out, the unknown name is kept as well.
    await page.evaluate(() => localStorage.clear());
    await page.goto(setup.link("paymens"));
    await expect(unknown).toBeVisible();
    await expect(page.getByLabel("Workspace name")).toHaveValue("paymens");
  } finally {
    await setup.dispose();
  }
});
