import { expect, test } from "vitest";

import {
  acceptResponder,
  createMemoryCarrierPair,
  openInitiator,
  type Session,
  type Stream,
} from "../src/index.ts";
import { testIdentity } from "./identity.ts";

function nextStream(session: Session): Promise<Stream> {
  return new Promise((resolve) => session.onStream(resolve));
}

async function connect() {
  const { environmentKey, device, verifyDevice } = await testIdentity();
  const [client, host] = createMemoryCarrierPair();
  // Closes the host's carrier right behind this many more frames.
  let framesBeforeClose = Infinity;
  const [initiator, responder] = await Promise.all([
    openInitiator(client, { environmentKey, device }),
    acceptResponder(
      {
        ...host,
        async send(bytes) {
          await host.send(bytes);
          framesBeforeClose -= 1;
          if (framesBeforeClose === 0) host.close(new Error("Peer closed."));
        },
      },
      { environmentKey, verifyDevice },
    ),
  ]);
  const opening = nextStream(responder);
  const call = initiator.openStream({ priority: "control" });
  const closeAfter = (frames: number) => {
    framesBeforeClose = frames;
  };
  return { host, initiator, call, served: await opening, closeAfter };
}

test("an answer that arrived before the peer closed is still delivered", async () => {
  const { initiator, call, served, closeAfter } = await connect();
  const messages = call.messages[Symbol.asyncIterator]();
  const answer = messages.next();
  const end = answer.then(() => messages.next());

  // The message and the stream's end. This side still decrypts them when the carrier closes.
  closeAfter(2);
  void served.send(Uint8Array.of(7)).catch(() => undefined);
  served.close();

  await expect(answer).resolves.toEqual({ done: false, value: Uint8Array.of(7) });
  await expect(end).resolves.toEqual({ done: true, value: undefined });
  expect((await initiator.closed).message).toBe("Peer closed.");
  expect(call.signal.aborted).toBe(true);
});

test("a closed peer refuses new streams and ends a call that has no answer", async () => {
  const { host, initiator, call } = await connect();
  const answer = call.messages[Symbol.asyncIterator]().next();
  host.close(new Error("Peer closed."));

  expect(() => initiator.openStream({ priority: "control" })).toThrow("Peer closed.");
  await expect(answer).rejects.toThrow("Peer closed.");
});

test("closing locally ends the session at once, also after the peer closed", async () => {
  const { host, initiator, call, served } = await connect();
  const answer = call.messages[Symbol.asyncIterator]().next();
  const sent = served.send(Uint8Array.of(7));
  host.close(new Error("Peer closed."));
  initiator.close(new Error("Closed here."));

  expect((await initiator.closed).message).toBe("Peer closed.");
  await expect(answer).rejects.toThrow("Peer closed.");
  await expect(sent).rejects.toThrow("Peer closed.");
});
