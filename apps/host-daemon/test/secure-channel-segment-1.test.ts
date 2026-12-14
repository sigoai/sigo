import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";

import { DEVICE_ACCESS_PATHS } from "@sigo/access/contract";
import { Access, identifyChannelDevice } from "@sigo/access/server";
import { INBOX_PATHS } from "@sigo/notifications/contract";
import { createLocalPortChannelCarrier, openLocalChannel } from "@sigo/relay/channel-client";
import {
  CHANNEL_PING_PATH,
  MOBILE_CHANNEL_IDLE_MS,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "@sigo/relay/contract";
import { createMemoryCarrierPair, type Stream } from "@sigo/secure-channel";
import { afterEach, expect, test, vi } from "vitest";

import { listenRelayChannelBridge, forwardRelayChannel } from "../src/relay-channel-bridge.ts";
import {
  resetFixture,
  fixture,
  deviceSigner,
  request,
  decode,
  encode,
  cleanup,
} from "./secure-channel-fixture.ts";

afterEach(resetFixture);

test("the channel and loopback dispatch Inbox through the same projection and a ticket is single use", async () => {
  const setup = await fixture();
  const access = new Access(setup.directory);
  try {
    const ticket = access.issueTicket().ticket;
    const device = await deviceSigner();
    const session = await setup.connect(device);
    expect(await request(session, INBOX_PATHS.inbox)).toMatchObject({
      headers: {
        status: 401,
      },
    });
    expect(
      await request(session, DEVICE_ACCESS_PATHS.ticket, {
        ticket,
      }),
    ).toMatchObject({
      headers: {
        status: 200,
      },
      body: {
        trusted: true,
      },
    });
    const local = await setup.local(INBOX_PATHS.inbox);
    expect(await request(session, INBOX_PATHS.inbox)).toMatchObject({
      headers: {
        status: local.status,
      },
      body: local.body,
    });
    const another = await setup.connect(await deviceSigner());
    expect(
      await request(another, DEVICE_ACCESS_PATHS.ticket, {
        ticket,
      }),
    ).toMatchObject({
      headers: {
        status: 403,
      },
      body: {
        error: "invalid_ticket",
      },
    });
    const sameDevice = await setup.connect(device);
    const rescannedTicket = access.issueTicket().ticket;
    expect(
      await request(sameDevice, DEVICE_ACCESS_PATHS.ticket, {
        ticket: rescannedTicket,
      }),
    ).toMatchObject({
      headers: {
        status: 200,
      },
      body: {
        trusted: true,
      },
    });
    expect(access.ticketStatus(rescannedTicket)).toMatchObject({
      state: "redeemed",
    });
    expect(
      await request(sameDevice, DEVICE_ACCESS_PATHS.ticket, {
        ticket: rescannedTicket,
      }),
    ).toMatchObject({
      headers: {
        status: 403,
      },
      body: {
        error: "invalid_ticket",
      },
    });
    const { id } = identifyChannelDevice(device.publicKey);
    expect(access.revokeKnownLocalDevice(id)).toBe(true);
    await Promise.race([
      Promise.all([session.closed, sameDevice.closed]),
      new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Channels survived device revocation.")),
          1000,
        );
        timer.unref();
      }),
    ]);
    const revoked = await setup.connect(device);
    expect(decode(revoked.reply)).toEqual({
      status: "revoked",
    });
    await revoked.closed;
  } finally {
    access.close();
  }
});
test("a frozen Mobile peer is reclaimed without expiring an unrelated channel", async () => {
  const setup = await fixture();
  const access = new Access(setup.directory);
  const device = await deviceSigner();
  const mobile = await setup.connect(device);
  expect(
    await request(mobile, DEVICE_ACCESS_PATHS.ticket, {
      ticket: access.issueTicket().ticket,
    }),
  ).toMatchObject({
    headers: {
      status: 200,
    },
  });
  const other = await setup.connect(device);
  let reclaimed = false;
  void mobile.closed.then(() => {
    reclaimed = true;
  });
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout"],
  });
  try {
    expect(
      await request(mobile, CHANNEL_PING_PATH, {
        mobile: true,
      }),
    ).toMatchObject({
      headers: {
        status: 204,
      },
    });
    await vi.advanceTimersByTimeAsync(MOBILE_CHANNEL_IDLE_MS - 1);
    expect(reclaimed).toBe(false);
    expect(
      await request(mobile, CHANNEL_PING_PATH, {
        mobile: true,
      }),
    ).toMatchObject({
      headers: {
        status: 204,
      },
    });
    await vi.advanceTimersByTimeAsync(MOBILE_CHANNEL_IDLE_MS - 1);
    expect(reclaimed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await mobile.closed;
    expect(reclaimed).toBe(true);
    expect(await request(other, CHANNEL_PING_PATH)).toMatchObject({
      headers: {
        status: 204,
      },
    });
  } finally {
    vi.useRealTimers();
    mobile.close();
    other.close();
    access.close();
  }
});
test("a trusted Inbox subscription emits its snapshot before the transport ACK", async () => {
  const setup = await fixture({
    core: true,
  });
  await expect.poll(async () => (await setup.local(INBOX_PATHS.inbox)).status).toBe(200);
  const access = new Access(setup.directory);
  const ticket = access.issueTicket().ticket;
  access.close();
  const device = await deviceSigner();
  const enrolled = await setup.connect(device);
  expect(
    await request(enrolled, DEVICE_ACCESS_PATHS.ticket, {
      ticket,
    }),
  ).toMatchObject({
    headers: {
      status: 200,
    },
  });
  enrolled.close();
  let sentByHost = 0;
  let releaseAck!: () => void;
  const emittedSnapshot = new Promise<void>((resolve) => {
    releaseAck = resolve;
  });
  let clientFlights = 0;
  const session = await setup.connect(device, {
    earlyData: {
      operation: INBOX_PATHS.stream,
      payload: encode({}),
    },
    leg: (client, server) => [
      {
        ...client,
        async send(frame) {
          if (++clientFlights === 2) await emittedSnapshot;
          return client.send(frame);
        },
      },
      {
        ...server,
        async send(frame) {
          await server.send(frame);
          if (++sentByHost === 3) releaseAck();
        },
      },
    ],
  });
  const early = await new Promise<Stream>((resolve) => session.onStream(resolve));
  early.close();
  expect(decode(early.options.metadata)).toEqual({
    path: INBOX_PATHS.stream,
  });
  const messages = early.messages[Symbol.asyncIterator]();
  const first = new TextDecoder().decode((await messages.next()).value);
  const [head, snapshot] = first.split("\n");
  expect(JSON.parse(head ?? "")).toMatchObject({
    status: 200,
  });
  expect(JSON.parse(snapshot ?? "")).toMatchObject({
    kind: "snapshot",
    inbox: {
      entries: [],
      fallback: [],
    },
  });
  early.reset();
});
test("an early Inbox topic confirms its snapshot and resumes without replacing unchanged state", async () => {
  const setup = await fixture({
    core: true,
  });
  await expect.poll(async () => (await setup.local(INBOX_PATHS.inbox)).status).toBe(200);
  const access = new Access(setup.directory);
  const ticket = access.issueTicket().ticket;
  access.close();
  const device = await deviceSigner();
  const enrolled = await setup.connect(device);
  expect(
    await request(enrolled, DEVICE_ACCESS_PATHS.ticket, {
      ticket,
    }),
  ).toMatchObject({
    headers: {
      status: 200,
    },
  });
  enrolled.close();
  const path = "/api/channel/topics/inbox";
  async function subscribe(body: object) {
    const session = await setup.connect(device, {
      earlyData: {
        operation: path,
        payload: encode(body),
      },
    });
    const stream = await new Promise<Stream>((resolve) => session.onStream(resolve));
    stream.close();
    const decoder = new TextDecoder();
    const messages = stream.messages[Symbol.asyncIterator]();
    let buffer = "";
    return {
      session,
      async next(): Promise<unknown> {
        while (!buffer.includes("\n")) {
          const read = await messages.next();
          if (read.done) throw new Error("Inbox topic ended before catch-up.");
          buffer += decoder.decode(read.value, {
            stream: true,
          });
        }
        const end = buffer.indexOf("\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        return JSON.parse(line);
      },
    };
  }
  const initial = await subscribe({});
  expect(await initial.next()).toMatchObject({
    status: 200,
  });
  const snapshot = await initial.next();
  expect(snapshot).toMatchObject({
    kind: "snapshot",
    inbox: {
      entries: [],
      fallback: [],
    },
  });
  const cursor = (
    snapshot as {
      cursor: unknown;
    }
  ).cursor;
  expect(await initial.next()).toEqual({
    kind: "caught-up",
    cursor,
  });
  initial.session.close();
  const resumed = await subscribe({
    cursor,
  });
  expect(await resumed.next()).toMatchObject({
    status: 200,
  });
  expect(await resumed.next()).toEqual({
    kind: "caught-up",
    cursor,
  });
  resumed.session.close();
  const replacement = await subscribe({
    cursor: {
      generation: "21a07aaf-935d-4bf8-ada4-562dda9c254d",
      seq: 1,
    },
  });
  expect(await replacement.next()).toMatchObject({
    status: 200,
  });
  expect(await replacement.next()).toEqual(snapshot);
  expect(await replacement.next()).toEqual({
    kind: "caught-up",
    cursor,
  });
  replacement.session.close();
});
test("the Local owner MessagePort uses the same Inbox topic and refuses ports without a Local owner session", async () => {
  const setup = await fixture({
    core: true,
  });
  await expect.poll(async () => (await setup.local(INBOX_PATHS.inbox)).status).toBe(200);
  const lifetime = new AbortController();
  try {
    async function onPort(cookie?: string) {
      const { port1, port2 } = new MessageChannel();
      const client = createLocalPortChannelCarrier(port1, lifetime.signal);
      const server = createLocalPortChannelCarrier(port2, lifetime.signal);
      void setup.running.openLocalChannel(cookie, server);
      return openLocalChannel(client);
    }
    const { cookie } = await setup.localCookie();
    const { session } = await onPort(cookie);
    const stream = session.openStream({
      priority: "metadata",
      metadata: encode({
        path: "/api/channel/topics/inbox",
      }),
    });
    await stream.send(encode({}));
    stream.close();
    const messages = stream.messages[Symbol.asyncIterator]();
    expect(decode((await messages.next()).value)).toMatchObject({
      status: 200,
    });
    expect(JSON.parse(new TextDecoder().decode((await messages.next()).value))).toMatchObject({
      kind: "snapshot",
    });
    const denied = await onPort();
    await denied.session.closed;
    expect(() =>
      denied.session.openStream({
        priority: "control",
      }),
    ).toThrow("Local channel closed.");
  } finally {
    lifetime.abort();
  }
});
test("the Local owner loopback channel requires matching Origin, protocol, and cookie", async () => {
  const setup = await fixture();
  const { url, cookie } = await setup.localCookie();
  function upgrade(
    origin: string,
    ownerCookie?: string,
    protocol: string = LOCAL_CHANNEL_PROTOCOL,
  ) {
    return new Promise<number | undefined>((resolve, reject) => {
      const outgoing = httpRequest(new URL(LOCAL_CHANNEL_PATH, url), {
        headers: {
          Origin: origin,
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
          "Sec-WebSocket-Protocol": protocol,
          ...(ownerCookie && {
            Cookie: ownerCookie,
          }),
        },
      });
      outgoing.once("upgrade", (response, socket) => {
        socket.destroy();
        resolve(response.statusCode);
      });
      outgoing.once("response", (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      outgoing.once("error", reject);
      outgoing.end();
    });
  }
  expect(await upgrade(url.origin)).toBe(403);
  expect(await upgrade("https://example.test", cookie)).toBe(403);
  expect(await upgrade(url.origin, cookie, "other-protocol")).toBe(426);
  expect(await upgrade(url.origin, cookie)).toBe(101);
});
test("the private worker bridge gates candidate channels until publication", async () => {
  const setup = await fixture();
  const controller = new AbortController();
  const bridge = await listenRelayChannelBridge(setup.running.acceptChannel, controller.signal);
  cleanup.push(() => bridge.stop());
  const device = await deviceSigner();
  const [client, relay] = createMemoryCarrierPair();
  let status = "waiting";
  const worker = forwardRelayChannel(bridge.address, relay, controller.signal);
  const opening = setup.open(client, device).then((session) => {
    status = "authenticated";
    return session;
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 25));
  expect(status).toBe("waiting");
  bridge.publish();
  const session = await opening;
  expect(await request(session, INBOX_PATHS.inbox)).toMatchObject({
    headers: {
      status: 401,
    },
  });
  controller.abort();
  await Promise.all([session.closed, worker]);
});
