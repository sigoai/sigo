import { expect, open, test } from "nsh/test";

import { disconnectText, parseConnections } from "./connectors-model.ts";

const at = (state: Record<string, string>) => ({
  width: 1440,
  height: 1120,
  platform: "macos" as const,
  storage: { sigo_fixture_state: JSON.stringify(state) },
});
const FIXTURE = "./DeskConnectors.fixture.tsx";

test("lists what each computer is signed in to, with the Bots that use it", async () => {
  const app = await open(FIXTURE, at({ view: "list" }));
  await app.waitFor("label:Linear, Payments, Connected");
  expect(app.shows("label:GitHub, zio-314, only acme-app, Connected")).toBe(true);
  expect(app.shows("label:Acme wiki, wiki.acme.example, Connected")).toBe(true);
  expect(app.shows("No Bot uses it")).toBe(true);
  expect(app.shows("Mac mini")).toBe(true);
  await app.press("label:Sentry on-call, Read only");
  await app.waitFor("Calls: open:bot:on-call:/?bot=on-call&env=env-mini&connectors=show");
});

test("Disconnect names the Bots that lose it, and what is left to do", async () => {
  const app = await open(FIXTURE, at({ view: "list" }));
  await app.waitFor("id:desk-settings-connection-linear");
  await app.press("id:desk-settings-connection-more-linear");
  expect(app.menu()?.map((item) => item.label)).toEqual(["Sign in again", "Disconnect…"]);
  await app.press("id:desk-settings-connection-more-github");
  expect(app.menu()?.map((item) => item.label)).toEqual(["Choose repositories…", "Disconnect…"]);
  await app.press("id:desk-settings-connection-more-linear");
  await app.chooseMenuItem("Disconnect…");
  await app.waitFor("Disconnect Linear?");
  expect(app.shows("id:desk-settings-disconnect-bots")).toBe(true);
  await app.press("id:desk-settings-disconnect-confirm");
  await app.waitFor("Calls: disconnect:env-macbook:linear");
  expect(app.shows("id:desk-settings-connection-linear")).toBe(false);
  expect(app.shows("id:desk-settings-connectors-leftover")).toBe(false);

  const left = await open(FIXTURE, at({ view: "notConfirmed" }));
  await left.waitFor("Linear is disconnected, with one thing left to do");
  expect(left.shows("id:desk-settings-connection-linear")).toBe(false);
  expect(left.shows("Open Linear")).toBe(true);
  await left.press("Dismiss");
  expect(left.shows("Open Linear")).toBe(false);
});

test("a computer that does not answer keeps the question open", async () => {
  const app = await open(FIXTURE, at({ view: "unreachable" }));
  await app.waitFor("id:desk-settings-connection-linear");
  await app.press("id:desk-settings-connection-more-linear");
  await app.chooseMenuItem("Disconnect…");
  await app.press("id:desk-settings-disconnect-confirm");
  await app.waitFor("id:desk-settings-disconnect-problem");
  await app.press("id:desk-settings-disconnect-cancel");
  expect(app.shows("id:desk-settings-connection-linear")).toBe(true);
});

test("what is broken has its one button, and an offline computer keeps its rows", async () => {
  const app = await open(FIXTURE, at({ view: "broken" }));
  await app.waitFor("Mac mini is offline");
  await app.press("label:Reconnect Linear, Payments");
  await app.waitFor("Calls: open:connector:/?connector=linear&env=env-macbook");
  expect(app.shows("label:Review Acme wiki, wiki.acme.example")).toBe(true);

  const later = await open(FIXTURE, at({ view: "list" }));
  await later.waitFor("label:Linear, Payments, Connected");
  await later.press("id:fixture-mini");
  await later.waitFor("label:Sentry, acme-app, Computer offline");
  expect(later.shows("id:desk-settings-connection-more-mini-sentry")).toBe(false);
  expect(later.shows("id:desk-settings-connection-more-sentry")).toBe(true);
});

test("says why there is nothing to list", async () => {
  const empty = await open(FIXTURE, at({ view: "empty" }));
  await empty.waitFor("No connectors yet");
  await empty.press("id:desk-settings-connectors-bot-iris");
  await empty.waitFor("Calls: open:bot:iris:/?bot=iris&env=env-macbook&connectors=add");

  const slow = await open(FIXTURE, at({ view: "slow" }));
  await slow.waitFor("Still waiting for your computers");
  const failed = await open(FIXTURE, at({ view: "error" }));
  await failed.waitFor("The connectors could not be loaded");
  const out = await open(FIXTURE, at({ signedIn: "false" }));
  await out.waitFor("Sign in to connect services for your Bots");
});

test("a server that was added by URL is told apart, and unknown answers are left out", () => {
  const rows = parseConnections(
    JSON.stringify({
      catalog: [{ id: "linear", name: "Linear", mark: "linear" }],
      connections: [
        {
          id: "w",
          kind: "owner_added",
          displayName: "Wiki",
          status: "active",
          serverUrl: "https://w.example/mcp",
        },
        {
          id: "l",
          kind: "catalog",
          connectorId: "linear",
          account: "Payments",
          status: "reauth_required",
        },
        { id: "x", kind: "catalog", connectorId: "linear", account: "", status: "from_the_future" },
      ],
      grants: [
        { botId: "iris", connectionId: "w", level: "write" },
        { botId: "nova", connectionId: "w", level: "off" },
      ],
    }),
  );
  expect(rows.map(({ id }) => id)).toEqual(["l", "w"]);
  expect(rows[1]?.uses).toEqual([{ botId: "iris", level: "write" }]);
  expect(disconnectText(rows[1]!, "MacBook Pro")).toBe(
    "Its address, its tools and its token are deleted from MacBook Pro. To use it again, you add it by URL. These Bots lose it:",
  );
  expect(parseConnections("[]")).toEqual([]);
});
