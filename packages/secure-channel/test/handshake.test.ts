import { expect, test } from "vitest";

import { acceptResponder, createMemoryCarrierPair, openInitiator } from "../src/index.ts";
import { testIdentity } from "./identity.ts";

test("one round trip admits explicitly permitted early intents before the reply", async () => {
  const { environmentKey, device, verifyDevice } = await testIdentity();
  const [client, host] = createMemoryCarrierPair();
  const order: string[] = [];
  const received = acceptResponder(
    {
      ...host,
      send: async (bytes) => {
        order.push("reply");
        await host.send(bytes);
      },
    },
    {
      environmentKey,
      verifyDevice,
      earlyOperations: new Map([
        [
          "subscribe",
          ({ replayable, payload }) => {
            expect(replayable).toBe(true);
            expect(payload).toEqual(Uint8Array.of(1));
            order.push("subscribe");
            return Uint8Array.of(2);
          },
        ],
      ]),
    },
  );
  const initiator = await openInitiator(client, {
    environmentKey,
    device,
    earlyData: { operation: "subscribe", payload: Uint8Array.of(1) },
  });
  const responder = await received;
  await responder.authenticated;
  expect(initiator.reply).toEqual(Uint8Array.of(2));
  expect(order).toEqual(["subscribe", "reply"]);
  initiator.close();
});

test.each(["key", "target"])(
  "fails closed when the initiator has the wrong environment %s",
  async (part) => {
    const { environmentKey, device, verifyDevice } = await testIdentity();
    const wrong = await testIdentity();
    const [client, host] = createMemoryCarrierPair();
    const initiatorKey =
      part === "key"
        ? wrong.environmentKey
        : { ...environmentKey, environmentId: "another-environment" };
    const results = await Promise.allSettled([
      openInitiator(client, { environmentKey: initiatorKey, device }),
      acceptResponder(host, { environmentKey, verifyDevice }),
    ]);
    expect(results.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  },
);

test.each(["untrusted", "unlisted"])(
  "defaults to rejecting early operations for %s intents",
  async (reason) => {
    const { environmentKey, device, verifyDevice } = await testIdentity();
    const [client, host] = createMemoryCarrierPair();
    let invoked = false;
    const [initiator, responder] = await Promise.all([
      openInitiator(client, {
        environmentKey,
        device,
        earlyData: { operation: "subscribe", payload: Uint8Array.of(3) },
      }),
      acceptResponder(host, {
        environmentKey,
        verifyDevice: reason === "untrusted" ? () => "untrusted" : verifyDevice,
        earlyOperations: new Map([
          [
            reason === "unlisted" ? "allowed" : "subscribe",
            () => {
              invoked = true;
            },
          ],
        ]),
      }),
    ]);
    await responder.authenticated;
    expect(invoked).toBe(false);
    expect(initiator.reply).toHaveLength(0);
    initiator.close();
  },
);

test("a captured first flight is replayable and cannot authenticate a fresh responder reply", async () => {
  const { environmentKey, device, verifyDevice } = await testIdentity();
  const [client, host] = createMemoryCarrierPair();
  const clientFrames: Uint8Array<ArrayBuffer>[] = [];
  const hostFrames: Uint8Array<ArrayBuffer>[] = [];
  const replays: boolean[] = [];
  const earlyOperations = new Map([
    [
      "read",
      (request: { replayable: true }) => {
        replays.push(request.replayable);
        return Uint8Array.of(31, 42, 53);
      },
    ],
  ]);
  const options = { environmentKey, verifyDevice, earlyOperations };
  const [initiator, responder] = await Promise.all([
    openInitiator(
      {
        ...client,
        send: async (bytes) => {
          clientFrames.push(bytes.slice());
          await client.send(bytes);
        },
      },
      { environmentKey, device, earlyData: { operation: "read", payload: Uint8Array.of(1) } },
    ),
    acceptResponder(
      {
        ...host,
        send: async (bytes) => {
          hostFrames.push(bytes.slice());
          await host.send(bytes);
        },
      },
      options,
    ),
  ]);
  await responder.authenticated;
  initiator.close();

  const [replayer, freshHost] = createMemoryCarrierPair();
  const replayReply = new Promise<Uint8Array>((resolve) => replayer.onMessage(resolve));
  const freshAcceptance = acceptResponder(freshHost, options);
  await replayer.open();
  await replayer.send(clientFrames[0]!);
  const secondResponder = await freshAcceptance;
  const ciphertext = await replayReply;
  expect(ciphertext.subarray(0, 65)).not.toEqual(hostFrames[0]!.subarray(0, 65));
  expect(ciphertext.subarray(65)).not.toEqual(hostFrames[0]!.subarray(65));
  expect(replays).toEqual([true, true]);
  await replayer.send(clientFrames[1]!);
  await expect(secondResponder.authenticated).rejects.toBeInstanceOf(Error);
  await secondResponder.closed;
});

test("tampering with a transport frame closes both peers", async () => {
  const { environmentKey, device, verifyDevice } = await testIdentity();
  const [client, host] = createMemoryCarrierPair();
  let tamper = false;
  const [initiator, responder] = await Promise.all([
    openInitiator(
      {
        ...client,
        send: async (bytes) => {
          const outgoing = bytes.slice();
          if (tamper) outgoing[outgoing.length - 1] = outgoing.at(-1)! ^ 1;
          await client.send(outgoing);
        },
      },
      { environmentKey, device },
    ),
    acceptResponder(host, { environmentKey, verifyDevice }),
  ]);
  await responder.authenticated;
  const dispatched: number[] = [];
  responder.onStream(({ id }) => dispatched.push(id));
  tamper = true;
  initiator.openStream({ priority: "control" });
  const failure = await responder.closed;
  expect(failure).toBeInstanceOf(Error);
  expect(await initiator.closed).toBeInstanceOf(Error);
  expect(dispatched).toEqual([]);
});

test("a stale certified key receives the replacement without authenticating a device", async () => {
  const { environmentKey, device } = await testIdentity();
  const [client, host] = createMemoryCarrierPair();
  const verifyDevice = () => {
    throw new Error("Device proof must not run for an unavailable key.");
  };
  const response = Uint8Array.of(7, 8, 9);
  const accepted = acceptResponder(host, {
    selectEnvironmentKey: () => ({ certificate: response }),
    verifyDevice,
  });
  await Promise.all([
    expect(accepted).rejects.toThrow(
      "The channel requires a refreshed Environment key certificate.",
    ),
    expect(
      openInitiator(client, { environmentKey, device, requestCertificateRefresh: true }),
    ).rejects.toMatchObject({ name: "ChannelKeyRefresh", certificate: response }),
  ]);
});
