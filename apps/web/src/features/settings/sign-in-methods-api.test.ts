import { createTestQueryClient } from "@sigo/state/testing";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { requireAccount } from "../account/account-session.ts";
import { larkResult, linkVerification } from "../account/lark-login.ts";
import { tokenKey } from "../account/official-site.ts";
import { addMethod } from "./sign-in-methods-api.ts";

vi.mock("../account/page-location.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../account/page-location.ts")>()),
  leaveApp: vi.fn(),
}));

const service = new URL("https://service.example");
const path = "/?service=https%3A%2F%2Fservice.example&settings=methods";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem(tokenKey(service));
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

test("adding Lark by address returns to Sign-in methods for explicit confirmation", async () => {
  history.replaceState(null, "", path);
  localStorage.setItem(tokenKey(service), "session");
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
    Response.json({
      attempt: crypto.randomUUID(),
      launch: service.origin + "/v1/lark/authorize",
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  await addMethod(service, { address: "acme" });
  expect(fetchMock).toHaveBeenCalledWith(
    new URL("/v1/lark/login", service),
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer session" }),
    }),
  );
  const body = z.string().parse(fetchMock.mock.calls[0]?.[1]?.body);
  const launch = z
    .object({ address: z.string(), link: z.boolean(), browser: z.string() })
    .parse(JSON.parse(body));
  expect(launch).toMatchObject({ address: "acme", link: true });

  const pending = "a".repeat(43);
  const hash = "lark=choice&company=Acme&pending=" + pending;
  await expect(
    requireAccount({
      queryClient: createTestQueryClient(),
      service,
      location: { hash } as Parameters<typeof requireAccount>[0]["location"],
    }),
  ).rejects.toMatchObject({ options: { href: path } });
  expect(larkResult(service, path)).toEqual({ lark: "choice", pending, company: "Acme" });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  const workspace = crypto.randomUUID();
  fetchMock.mockResolvedValueOnce(Response.json({ linked: true, workspace }));
  await expect(linkVerification(service, pending)).resolves.toEqual({ linked: true, workspace });
  expect(fetchMock).toHaveBeenLastCalledWith(
    new URL("/v1/lark/decision", service),
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer session" }),
      body: JSON.stringify({ pending, browser: launch.browser, action: "link" }),
    }),
  );
});
