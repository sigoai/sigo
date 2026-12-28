import { expect, it } from "vitest";

import { resolveMobileLaunch } from "./mobile-launch.ts";
import { initialMobileNavigation } from "./mobile-navigation.ts";
import { terminalLink } from "./terminal-link.ts";

const service = new URL("https://sigo.example");
const reference = { environmentId: "computer", coreId: "core", terminalId: "incoming" };
const incoming = terminalLink(service, "computer", reference);
const PAIR_TOKEN = "A".repeat(43);
const PAIR_ENVIRONMENT = "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b";
const pairLink = `sigo://add?${new URLSearchParams({
  s: "https://sigo.example",
  e: PAIR_ENVIRONMENT,
  k: PAIR_TOKEN,
  t: PAIR_TOKEN,
  l: PAIR_TOKEN,
  a: "alex-chen",
  p: "github",
  c: "MacBook Pro",
  n: "3",
}).toString()}`;

it("leaves destination empty on ordinary cold start and push notification launches", () => {
  expect(resolveMobileLaunch(null, false, service)).toEqual({
    destination: undefined,
    fromLink: false,
  });
  expect(resolveMobileLaunch(null, false, undefined)).toEqual({
    destination: undefined,
    fromLink: false,
  });
  expect(resolveMobileLaunch(incoming.href, true, service)).toEqual({
    destination: undefined,
    fromLink: false,
  });
  expect(resolveMobileLaunch(null, true, service)).toEqual({
    destination: undefined,
    fromLink: false,
  });
});

it("resolves incoming terminal, Inbox, and pairing deep links", () => {
  expect(resolveMobileLaunch(incoming.href, false, service)).toEqual({
    destination: { kind: "terminal", link: incoming },
    fromLink: true,
  });
  expect(resolveMobileLaunch(incoming.href, false, new URL("https://other.example"))).toEqual({
    destination: undefined,
    fromLink: true,
  });
  expect(resolveMobileLaunch("sigo://inbox", false, service)).toEqual({
    destination: { kind: "inbox" },
    fromLink: true,
  });
  expect(resolveMobileLaunch(pairLink, false, service)).toEqual({
    destination: {
      kind: "pair",
      code: {
        service: "https://sigo.example",
        environmentId: PAIR_ENVIRONMENT,
        fingerprint: PAIR_TOKEN,
        code: PAIR_TOKEN,
        login: PAIR_TOKEN,
        account: "alex-chen",
        provider: "github",
        computer: "MacBook Pro",
        computers: 3,
      },
    },
    fromLink: true,
  });
});

it("resolves universal and custom-scheme Workspace join links", () => {
  expect(resolveMobileLaunch("https://sigo.sh/join/inv_token_1", false, service)).toEqual({
    destination: { kind: "workspace_join", token: "inv_token_1", source: "invitation" },
    fromLink: true,
  });
  expect(
    resolveMobileLaunch(
      "sigo://join/lnk_reusable_9?service=https%3A%2F%2Fsigo.example",
      false,
      service,
    ),
  ).toEqual({
    destination: {
      kind: "workspace_join",
      token: "lnk_reusable_9",
      source: "link",
      service,
    },
    fromLink: true,
  });
});

it("opens Account and Workspace Explainer links without accepting another Service", () => {
  const id = "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b";
  const privateLink = `https://app.sigo.sh/?explainers=${id}&service=${service.origin}`;
  expect(resolveMobileLaunch(privateLink, false, service).destination).toEqual({
    kind: "explainer",
    target: { id },
  });
  const sharedLink = `sigo://explainers?workspaces=team&sharedExplainer=${id}`;
  expect(resolveMobileLaunch(sharedLink, false, service).destination).toEqual({
    kind: "explainer",
    target: { id, workspaceId: "team" },
  });
  expect(
    resolveMobileLaunch(privateLink, false, new URL("https://other.example")).destination,
  ).toBeUndefined();
});

it("knows the answer of a sign-in that nobody waits for any more", () => {
  expect(resolveMobileLaunch("sigo://oauth/callback#code=c&state=s", false, service)).toEqual({
    destination: { kind: "lost_connector_sign_in" },
    fromLink: true,
  });
  expect(initialMobileNavigation({ kind: "lost_connector_sign_in" }).tab).toBe("bots");
});
