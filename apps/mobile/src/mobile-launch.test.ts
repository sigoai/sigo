import { describe, expect, it } from "vitest";

import { resolveMobileLaunch } from "./mobile-launch.ts";
import { initialMobileNavigation } from "./mobile-navigation.ts";
import { terminalLink } from "./terminal-link.ts";

const service = new URL("https://sigo.example");
const reference = {
  environmentId: "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b",
  coreId: "core",
  terminalId: "incoming",
};
const incoming = terminalLink(service, reference);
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

it("preserves the opaque decision from a linked service across a signed-out launch", () => {
  const href =
    "https://bots.example.org:8443/computers/01234567-89ab-cdef-0123-456789abcdef/bots/iris?decision=task%3At1%3Arequest%3AQ+%2B%26%23%2F%E9%9B%AA";
  expect(resolveMobileLaunch(href, false, undefined).destination).toEqual({
    kind: "bot",
    origin: "https://bots.example.org:8443",
    ref: { environmentId: "01234567-89ab-cdef-0123-456789abcdef", botId: "iris" },
    place: { decision: "task:t1:request:Q +&#/雪" },
  });
  // The address may carry more (SIGO-1479), and nothing in it chooses another service.
  expect(
    resolveMobileLaunch(href + "&service=https://elsewhere.example", false, service).destination,
  ).toEqual(resolveMobileLaunch(href, false, service).destination);
  for (const invalid of [
    href + "&decision=another",
    href + "#extra",
    href.replace("https:", "http:"),
    href.replace("https://", "https://user@"),
    href.replace("/iris?", "/../iris?"),
    href.replace("iris?", "i?"),
    href.replace("task%3At1", "%00"),
    href.replace("task%3At1", "%FF"),
    href.replace("task%3At1", "雪".repeat(43)),
  ]) {
    expect(resolveMobileLaunch(invalid, false, service).destination).toBeUndefined();
  }
});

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

it("opens a Computer on the current Service from a workbench link", () => {
  const url = `sigo://workbench/computers/${reference.environmentId}`;
  expect(resolveMobileLaunch(url, false, service).destination).toEqual({
    kind: "computer",
    environmentId: reference.environmentId,
  });
  expect(resolveMobileLaunch(url, false, undefined).destination).toBeUndefined();
  expect(
    resolveMobileLaunch(url + "?service=https://other.example", false, service).destination,
  ).toBeUndefined();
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

describe("Explainer links", () => {
  const id = "3f1c9a2e-6b7d-4e5f-8a9b-0c1d2e3f4a5b";
  const official = new URL("https://api.sigo.sh");
  const named = `service=${encodeURIComponent(service.origin)}`;
  const open = (link: string, on = service) => resolveMobileLaunch(link, false, on).destination;

  it.each([
    ["the site of the Service", `https://sigo.sh/explainers/${id}`, official],
    ["the former host of the site", `https://app.sigo.sh/explainers/${id}`, official],
    ["a Service with its own site", `https://sigo.example/explainers/${id}`, service],
    ["a Service that the link names", `https://sigo.sh/explainers/${id}?${named}`, service],
    ["the scheme of the app", `sigo://workbench/explainers/${id}`, service],
    ["the scheme in another case", `SIGO://Workbench/explainers/${id}`, service],
    ["a link that a chat app marked", `https://sigo.sh/explainers/${id}?utm_source=lark`, official],
  ])("open a person's own Explainer from %s", (_from, link, on) => {
    expect(open(link, on)).toEqual({ kind: "explainer", target: { id } });
    const shared = link.replace("/explainers/", "/edgex/explainers/");
    expect(open(shared, on)).toEqual({ kind: "explainer", target: { id, address: "edgex" } });
  });

  it.each([
    ["another Service", `https://sigo.sh/explainers/${id}?${named}`, official],
    ["the Service of the site", `https://sigo.sh/explainers/${id}`, service],
    ["a foreign site", `https://evil.example/explainers/${id}?${named}`, service],
    ["no Explainer", "https://sigo.sh/explainers/list", official],
    ["the former grammar", `https://sigo.sh/?explainers=${id}`, official],
  ])("open nothing when they name %s", (_named, link, on) => {
    expect(open(link, on)).toBeUndefined();
  });
});

it("knows the answer of a sign-in that nobody waits for any more", () => {
  expect(resolveMobileLaunch("sigo://oauth/callback#code=c&state=s", false, service)).toEqual({
    destination: { kind: "lost_connector_sign_in" },
    fromLink: true,
  });
  expect(initialMobileNavigation({ kind: "lost_connector_sign_in" }).tab).toBe("bots");
});
