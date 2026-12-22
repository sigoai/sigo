import { expect } from "@playwright/test";
import { z } from "zod";

import {
  accountSessionSchema,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
} from "#test-fixtures/accounts-contract";

import type { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import type { NativeDesktopClient, NativeDesktopSession } from "./desktop-native-fixture.ts";

export async function waitForDesktopSignInBrowserUrl(client: NativeDesktopClient): Promise<string> {
  const path = new RegExp(`^${DESKTOP_SIGN_IN_REQUESTS_PATH}/[A-Za-z0-9_-]{43}/browser$`);
  let browserUrl: string | undefined;
  await expect
    .poll(
      async () => {
        browserUrl = (await client.externalUrls()).findLast((url) =>
          path.test(new URL(url).pathname),
        );
        return browserUrl;
      },
      { timeout: 15_000, message: "Desktop opens the sign-in request" },
    )
    .toBeDefined();
  if (!browserUrl) throw new Error("Desktop did not open its sign-in request");
  return browserUrl;
}

export async function signInNativeDesktop(
  session: NativeDesktopSession,
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
) {
  await session.client.clearExternalUrls();
  expect((await session.client.accountSignIn()).phase).toBe("signingIn");
  const browserUrl = await waitForDesktopSignInBrowserUrl(session.client);
  const opened = new URL(browserUrl);
  expect(opened.origin).toBe(service.origin.origin);
  expect(opened.hash).toBe("");
  const path = opened.pathname.replace(/\/browser$/, "");

  const bearer = await signInOnWeb(service, github);
  const headers = { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" };
  const web = accountSessionSchema.parse(
    await (await service.fetch("/api/auth/get-session", { headers })).json(),
  );
  if (!web) throw new Error("Browser sign-in did not establish a Web session");
  const approval = await service.fetch(`${path}/approve`, {
    method: "POST",
    headers,
    body: JSON.stringify({ accountId: web.user.id }),
  });
  expect(approval.status).toBe(200);
  await expect
    .poll(
      async () =>
        z.object({ state: z.string() }).parse(await (await service.fetch(path)).json()).state,
      { timeout: 20_000 },
    )
    .toBe("complete");
  await expect
    .poll(async () => (await session.client.accountSnapshot()).phase, { timeout: 20_000 })
    .toBe("signedIn");
  return session.client.accountSnapshot();
}
