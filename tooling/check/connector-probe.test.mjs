import { createServer } from "node:http";

import { expect, onTestFinished, test } from "vitest";

import { probeCatalog } from "./connector-probe.mjs";

/**
 * A local service with its own authorization server. `routes` replaces answers by path; a function
 * gets the origin. Every request is recorded.
 */
async function fakeService(routes = {}) {
  const requests = [];
  const server = createServer((request, response) => {
    const origin = `http://${request.headers.host}`;
    requests.push({ method: request.method, path: request.url, headers: request.headers });
    const answers = {
      "/mcp": () => ({
        status: 401,
        headers: {
          "www-authenticate": `Bearer realm="OAuth", resource_metadata="${origin}/resource"`,
        },
      }),
      "/resource": () => ({
        body: { resource: `${origin}/mcp`, authorization_servers: [`${origin}/tenant`] },
      }),
      "/.well-known/oauth-authorization-server/tenant": () => ({
        body: authorizationServer(origin),
      }),
      ...routes,
    };
    const {
      status = 200,
      headers = {},
      body = "",
    } = answers[request.url]?.(origin) ?? {
      status: 404,
    };
    response.writeHead(status, headers);
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const entry = (overrides) => ({
    id: "example",
    serverUrl: `${origin}/mcp`,
    signIn: ["oauth", "token"],
    ...overrides,
  });
  return { entry, origin, requests };
}

const authorizationServer = (origin, overrides) => ({
  issuer: `${origin}/tenant`,
  authorization_endpoint: `${origin}/authorize`,
  token_endpoint: `${origin}/token`,
  registration_endpoint: `${origin}/register`,
  code_challenge_methods_supported: ["S256"],
  client_id_metadata_document_supported: true,
  ...overrides,
});

const METADATA = "/.well-known/oauth-authorization-server/tenant";
const probe = (...entries) => probeCatalog(entries, { retryDelayMs: 0 });

test("an entry whose sign-in metadata is complete passes", async () => {
  const { entry } = await fakeService();
  expect(await probe(entry())).toEqual([{ id: "example", failure: null }]);
});

test("an entry that only takes a pasted token needs no more than the 401", async () => {
  const { entry, requests } = await fakeService({ "/mcp": () => ({ status: 401 }) });
  expect(await probe(entry({ signIn: ["token"] }))).toEqual([{ id: "example", failure: null }]);
  expect(requests.map(({ path }) => path)).toEqual(["/mcp"]);
});

test("a wrong address names the entry and the step, and leaves the other entries alone", async () => {
  const { entry, origin } = await fakeService();
  const wrong = `${origin}/moved`;
  expect(await probe(entry({ id: "broken", serverUrl: wrong }), entry())).toEqual([
    {
      id: "broken",
      failure: {
        step: "server answers 401 and names its metadata",
        reason: `${wrong} answered 404 instead of 401`,
      },
    },
    { id: "example", failure: null },
  ]);
});

test("a service that does not answer is a failure of the first step", async () => {
  const [{ failure }] = await probe({
    id: "gone",
    serverUrl: "http://127.0.0.1:1/mcp",
    signIn: ["token"],
  });
  expect(failure.step).toBe("server answers 401");
  expect(failure.reason).toMatch(/^http:\/\/127\.0\.0\.1:1\/mcp did not answer/);
});

test("each sign-in step fails under its own name", async () => {
  const withServer = (overrides) => ({
    [METADATA]: (origin) => ({ body: authorizationServer(origin, overrides) }),
  });
  const cases = [
    [{ "/mcp": () => ({ status: 200 }) }, "server answers 401 and names its metadata"],
    [
      { "/mcp": () => ({ status: 401, headers: { "www-authenticate": "Bearer" } }) },
      "server answers 401 and names its metadata",
    ],
    [
      { "/mcp": () => ({ status: 308, headers: { location: "/v2/mcp" } }) },
      "server answers 401 and names its metadata",
    ],
    [{ "/resource": () => ({ status: 404 }) }, "protected resource metadata"],
    [{ "/resource": () => ({ body: "<html>" }) }, "protected resource metadata"],
    [
      { "/resource": () => ({ body: { resource: "https://other.example/mcp" } }) },
      "protected resource metadata",
    ],
    [
      { "/resource": (origin) => ({ body: { resource: `${origin}/mcp` } }) },
      "authorization server metadata",
    ],
    [{ [METADATA]: () => ({ status: 404 }) }, "authorization server metadata"],
    [withServer({ issuer: "https://other.example" }), "authorization server metadata"],
    [withServer({ token_endpoint: undefined }), "authorization server metadata"],
    [withServer({ code_challenge_methods_supported: ["plain"] }), "PKCE with S256"],
    [withServer({ code_challenge_methods_supported: undefined }), "PKCE with S256"],
    [withServer({ registration_endpoint: undefined }), "client registration"],
    [
      withServer({
        registration_endpoint: undefined,
        client_id_metadata_document_supported: undefined,
      }),
      "client registration",
    ],
  ];
  for (const [routes, step] of cases) {
    const { entry } = await fakeService(routes);
    expect(await probe(entry())).toMatchObject([{ id: "example", failure: { step } }]);
  }
});

test("an entry with dynamic registration alone passes", async () => {
  const { entry } = await fakeService({
    [METADATA]: (origin) => ({
      body: authorizationServer(origin, { client_id_metadata_document_supported: undefined }),
    }),
  });
  expect(await probe(entry())).toEqual([{ id: "example", failure: null }]);
});

const CODE = "/login/device/code";

/** A service that signs in with a code, as GitHub does. */
async function deviceService(routes = {}, overrides = {}) {
  const service = await fakeService({
    [METADATA]: (origin) => ({
      body: authorizationServer(origin, {
        registration_endpoint: undefined,
        device_authorization_endpoint: `${origin}${CODE}`,
        ...overrides,
      }),
    }),
    // As GitHub answered on 2026-12-26.
    [CODE]: () => ({ status: 404, body: { error: "Not Found" } }),
    ...routes,
  });
  const entry = service.entry({
    signIn: ["device_code", "token"],
    deviceSignIn: {
      clientId: "public-client",
      codeUrl: `${service.origin}${CODE}`,
      tokenUrl: `${service.origin}/token`,
    },
  });
  return { entry, requests: service.requests };
}

test("an entry that signs in with a code is asked for one without naming a client", async () => {
  const { entry, requests } = await deviceService();
  expect(await probe(entry)).toEqual([{ id: "example", failure: null }]);
  const [asked, ...more] = requests.filter(({ method }) => method !== "GET");
  expect(more).toEqual([]);
  expect(asked).toMatchObject({ method: "POST", path: CODE, headers: { "content-length": "0" } });
  expect(JSON.stringify(requests)).not.toContain("public-client");
});

test("a code address that moved or died fails", async () => {
  const cases = [
    [{ [CODE]: () => ({ status: 422, body: "<html>" }) }, {}, "device code address"],
    [{ [CODE]: () => ({ status: 404 }) }, {}, "device code address"],
    [{}, { device_authorization_endpoint: undefined }, "authorization server metadata"],
    [{}, { token_endpoint: "https://other.example/token" }, "authorization server metadata"],
    [{ "/mcp": () => ({ status: 401 }) }, {}, "server answers 401 and names its metadata"],
  ];
  for (const [routes, overrides, step] of cases) {
    const { entry } = await deviceService(routes, overrides);
    expect(await probe(entry)).toMatchObject([{ failure: { step } }]);
  }
});

test("a temporary error is tried again before it counts", async () => {
  let answers = 0;
  const { entry } = await fakeService({
    "/mcp": () => {
      answers += 1;
      return { status: answers < 3 ? 503 : 401 };
    },
  });
  expect(await probe(entry({ signIn: ["token"] }))).toEqual([{ id: "example", failure: null }]);
  expect(answers).toBe(3);
});

test("it only reads, without credentials and under a generic client name", async () => {
  const { entry, requests } = await fakeService();
  await probe(entry());
  expect(requests).toHaveLength(3);
  for (const { method, path, headers } of requests) {
    expect(method).toBe("GET");
    expect(path).not.toBe("/register");
    expect(headers["user-agent"]).toBe("mcp-client");
    expect(headers).not.toHaveProperty("authorization");
    expect(headers).not.toHaveProperty("cookie");
    expect(JSON.stringify(headers)).not.toMatch(/sigo/i);
  }
});

test("text from a service stays short and on one line", async () => {
  const { entry } = await fakeService({
    [METADATA]: (origin) => ({
      body: authorizationServer(origin, { issuer: `a\n${"b".repeat(5000)}` }),
    }),
  });
  const [{ failure }] = await probe(entry());
  expect(failure.reason).not.toContain("\n");
  expect(failure.reason.length).toBeLessThan(500);
});
