import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { startAccountSite, startLocalService, type AccountSite } from "./account-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";

// SIGO-405 / Decision 0080 / ADR-0002 item 7: Desktop signed-out Account page self-hosted server switch.
// Verifies invalid address & bad `/.well-known/sigo` inline errors (no second dialog), switching to a valid
// self-hosted server (updating preload `service`, CSP `connect-src`, and signing in immediately without
// restarting Electron), persistence in `userData/service-origin.json` across relaunch, and returning back
// to the official server (`Use the official server`).

const cleanups: (() => unknown)[] = [];

test.afterEach(async () => {
  const errors: unknown[] = [];
  for (const cleanup of cleanups.splice(0).toReversed()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Desktop self-host test cleanup failed.");
});

async function startOfficial(github: ReturnType<typeof fakeGitHub>): Promise<AccountSite> {
  const site = await startAccountSite({ github });
  cleanups.push(() => site.dispose());
  return site;
}

async function startSelfHosted(
  options: Parameters<typeof startLocalService>[0],
): Promise<Awaited<ReturnType<typeof startLocalService>>> {
  const started = await startLocalService(options);
  cleanups.push(() => started.service.dispose());
  return started;
}

// Write the title as a literal: design-board manifest case registration (`design:check`) looks it up by exact title text.
test("desktop self-hosted server switch: invalid address errors, valid switch with sign-in and persistence, and back to official @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical session for Electron.");
  test.setTimeout(120_000);

  const root = mkdtempSync("/tmp/sigo-405-");
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const serviceFile = join(root, "desktop", "service-origin.json");

  const officialGitHub = fakeGitHub();
  const selfHostGitHub = fakeGitHub();
  const officialSite = await startOfficial(officialGitHub);
  const selfHosted = await startSelfHosted({
    webOrigin: officialSite.webOrigin,
    github: selfHostGitHub,
  });
  const misdeclared = await startSelfHosted({
    webOrigin: officialSite.webOrigin,
    declaredOrigin: "https://relay.example.com",
  });
  const noProviders = await startSelfHosted({
    webOrigin: officialSite.webOrigin,
    bindings: {
      GITHUB_CLIENT_ID: "",
      GITHUB_CLIENT_SECRET: "",
      GOOGLE_CLIENT_ID: "",
      GOOGLE_CLIENT_SECRET: "",
    },
  });
  // Start and immediately stop a server to get an unreachable loopback port.
  const closed = await startLocalService({ webOrigin: officialSite.webOrigin });
  const closedOrigin = closed.address.origin;
  await closed.service.dispose();

  let app: ElectronApplication | undefined;
  cleanups.push(async () => {
    await app?.close();
    app = undefined;
  });

  app = await launchDesktop(root, officialSite.service.origin);
  let window = await app.firstWindow({ timeout: 10_000 });
  await window.goto(new URL("/?settings=account", window.url()).href);

  const dialog = () => window.getByRole("dialog", { name: "Settings" });
  const account = () => dialog().getByRole("region", { name: "Account" });

  await expect(account()).toContainText("Official · accounts and relay run on Sigo's service", {
    timeout: 20_000,
  });
  expect(
    await window.evaluate(() => Reflect.get(window, "desktopWorkbench").service as string | null),
  ).toBe(officialSite.service.origin.origin);

  // Expand inline self-hosted server form inside the Account card (never a second dialog).
  await account().getByRole("button", { name: "Use self-hosted server" }).click();
  await expect(window.getByRole("dialog")).toHaveCount(1);
  await expect(account().getByRole("button", { name: "Use self-hosted server" })).toHaveCount(0);
  const addressInput = () => account().getByLabel("Server address");
  await expect(addressInput()).toBeVisible();
  await expect(addressInput()).toHaveAttribute("type", "url");
  await expect(addressInput()).toHaveAttribute("placeholder", "https://sigo.example.com");

  const submitAddress = async (value: string) => {
    await addressInput().fill(value);
    await account().getByRole("button", { name: "Continue" }).click();
  };

  // Invalid addresses and failing /.well-known/sigo probes show inline errors and stay on Official.
  const errorAlert = () => account().getByRole("alert");

  await submitAddress("http://relay.example.com");
  await expect(errorAlert()).toHaveText(
    "Server address must start with https:// and have no path.",
  );

  await submitAddress(closedOrigin);
  await expect(errorAlert()).toHaveText(
    "Could not reach this address. Check the URL and your network.",
  );

  // Static web origin returns 404 for /.well-known/sigo -> not a Sigo service.
  await submitAddress(officialSite.webOrigin);
  await expect(errorAlert()).toHaveText("This address is not a Sigo service.");

  await submitAddress(misdeclared.address.origin);
  await expect(errorAlert()).toHaveText(
    "This server declares its address as relay.example.com, which doesn't match the URL entered. Check its SIGO_SERVICE_ORIGIN.",
  );

  await submitAddress(noProviders.address.origin);
  await expect(errorAlert()).toHaveText("This server has no sign-in providers configured.");

  expect(existsSync(serviceFile)).toBe(false);
  await expect(account()).toContainText("Official · accounts and relay run on Sigo's service");

  // Switch to a valid self-hosted server: persists choice, reloads with updated preload service & CSP.
  await submitAddress(selfHosted.address.origin);
  await expect(account()).toContainText(`${selfHosted.address.host} · self-hosted server`, {
    timeout: 20_000,
  });
  await expect(addressInput()).toHaveCount(0);
  expect(existsSync(serviceFile)).toBe(true);
  expect(statSync(serviceFile).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(serviceFile, "utf8"))).toEqual({
    service: selfHosted.address.origin,
  });

  // Renderer preload service and CSP connect-src both updated without restarting Electron.
  expect(
    await window.evaluate(() => Reflect.get(window, "desktopWorkbench").service as string | null),
  ).toBe(selfHosted.address.origin);
  const cspHeader = await window.evaluate(async () => {
    const response = await fetch("/");
    return response.headers.get("content-security-policy") ?? "";
  });
  // connect-src follows the switched Service's discovered Relay origin (ADR-0040), not its API origin.
  expect(cspHeader).toContain(`ws://${selfHosted.service.relayOrigin.host}`);
  expect(cspHeader).not.toContain(`ws://${officialSite.service.relayOrigin.host}`);

  // Sign in immediately against the switched self-hosted server (browser OAuth) without restarting Electron.
  await signInDesktop(app, window, selfHosted.service, selfHostGitHub);
  await expect(account()).toContainText("Ada Lovelace", { timeout: 20_000 });
  await expect(account()).toContainText(selfHosted.address.host);
  await expect(account()).not.toContainText("official server");
  const computers = dialog().getByRole("region", { name: "My computers" });
  await expect(computers.getByRole("listitem", { name: hostname() })).toContainText("Online", {
    timeout: 20_000,
  });

  // Relaunch Electron: persisted self-hosted choice survives restart.
  await app.close();
  app = undefined;
  app = await launchDesktop(root, officialSite.service.origin);
  window = await app.firstWindow({ timeout: 10_000 });
  await window.goto(new URL("/?settings=account", window.url()).href);
  await expect(account()).toContainText("Ada Lovelace", { timeout: 20_000 });
  await expect(account()).toContainText(selfHosted.address.host);
  expect(
    await window.evaluate(() => Reflect.get(window, "desktopWorkbench").service as string | null),
  ).toBe(selfHosted.address.origin);

  // Sign out, expand via Change server, and switch back to Official via "Use the official server".
  await account().getByRole("button", { name: "Sign out" }).click();
  await expect(account()).toContainText(`${selfHosted.address.host} · self-hosted server`, {
    timeout: 15_000,
  });
  await account().getByRole("button", { name: "Change server" }).click();
  await expect(addressInput()).toBeVisible();
  await account().getByRole("button", { name: "Use the official server" }).click();

  await expect(account()).toContainText("Official · accounts and relay run on Sigo's service", {
    timeout: 20_000,
  });
  expect(existsSync(serviceFile)).toBe(false);
  expect(
    await window.evaluate(() => Reflect.get(window, "desktopWorkbench").service as string | null),
  ).toBe(officialSite.service.origin.origin);
  const officialCsp = await window.evaluate(async () => {
    const response = await fetch("/");
    return response.headers.get("content-security-policy") ?? "";
  });
  expect(officialCsp).toContain(`ws://${officialSite.service.relayOrigin.host}`);
  expect(officialCsp).not.toContain(`ws://${selfHosted.service.relayOrigin.host}`);

  // Relaunch Electron again: stays on Official.
  await app.close();
  app = undefined;
  app = await launchDesktop(root, officialSite.service.origin);
  window = await app.firstWindow({ timeout: 10_000 });
  await window.goto(new URL("/?settings=account", window.url()).href);
  await expect(account()).toContainText("Official · accounts and relay run on Sigo's service", {
    timeout: 20_000,
  });
});
