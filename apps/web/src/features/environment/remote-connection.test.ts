import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ServiceDiscoveryUnavailable } from "../account/account-api.ts";
import { browserRelayAccount } from "./remote-connection.ts";

// ADR-0040: the Service is identified by its API origin and advertises a separate Relay origin in `/.well-known/sigo`.
// The browser reads discovery from the Service origin, keeps every Account HTTP call there, and hands out the
// discovered Relay origin for tunnels without deriving one origin from the other.

const requests: string[] = [];
let discovery: () => Response;

function metadata(service: string, relay: string) {
  return {
    service: "sigo",
    version: 2,
    providers: ["github"],
    jwks: `${service}/api/auth/jwks`,
    web: "https://sigo.example",
    relay,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string) => {
    requests.push(input);
    const url = new URL(input);
    if (url.pathname === "/.well-known/sigo") return discovery();
    if (url.pathname === "/v1/account/environments")
      return Response.json({ quota: 3, environments: [] });
    return new Response(null, { status: 404 });
  });
});

afterEach(() => {
  requests.length = 0;
  localStorage.clear();
  vi.unstubAllGlobals();
});

test("relay origin comes from Service discovery and is read once; Account HTTP stays on the Service origin", async () => {
  const service = new URL("https://api.one.example");
  discovery = () => Response.json(metadata(service.origin, "https://relay.one.example"));
  localStorage.setItem(`sigo-account:${service.origin}`, "bearer-token");
  const account = browserRelayAccount(service);

  const [first, second] = await Promise.all([account.relay(), account.relay()]);
  expect(first.href).toBe("https://relay.one.example/");
  expect((await account.relay()).href).toBe("https://relay.one.example/");
  expect(second).toBe(first);
  await account.environments();

  expect(requests).toEqual([
    "https://api.one.example/.well-known/sigo",
    "https://api.one.example/v1/account/environments",
  ]);
});

test("a discovery failure is reported and not cached, so the next call reads discovery again", async () => {
  const service = new URL("https://api.two.example");
  discovery = () => new Response(null, { status: 503 });
  const account = browserRelayAccount(service);

  await expect(account.relay()).rejects.toBeInstanceOf(ServiceDiscoveryUnavailable);
  discovery = () => Response.json(metadata(service.origin, "https://relay.two.example"));
  expect((await account.relay()).href).toBe("https://relay.two.example/");
  expect(requests).toEqual([
    "https://api.two.example/.well-known/sigo",
    "https://api.two.example/.well-known/sigo",
  ]);
});

test("a discovery document whose relay is not a bare origin is rejected", async () => {
  const service = new URL("https://api.three.example");
  discovery = () => Response.json(metadata(service.origin, "https://relay.three.example/path"));

  await expect(browserRelayAccount(service).relay()).rejects.toBeInstanceOf(
    ServiceDiscoveryUnavailable,
  );
});
