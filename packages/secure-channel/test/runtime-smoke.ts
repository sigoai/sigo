import {
  acceptResponder,
  createMemoryCarrierPair,
  openInitiator,
  type Stream,
} from "../src/index.ts";
import { testIdentity } from "./identity.ts";

export async function runRuntimeSmoke(): Promise<string> {
  const { environmentKey, device, verifyDevice } = await testIdentity();
  const [client, host] = createMemoryCarrierPair({ maxFrameSize: 512 });
  let sentFrames = 0;
  const [initiator, responder] = await Promise.all([
    openInitiator(
      {
        ...client,
        send: async (bytes) => {
          sentFrames++;
          await client.send(bytes);
        },
      },
      {
        environmentKey,
        device,
        rekeyAfterFrames: 2,
        earlyData: { operation: "read", payload: Uint8Array.of(12) },
      },
    ),
    acceptResponder(host, {
      environmentKey,
      verifyDevice,
      earlyOperations: new Map([
        [
          "read",
          ({ payload, replayable }) => {
            if (!replayable || payload[0] !== 12) throw new Error("Unexpected early data.");
            return Uint8Array.of(14);
          },
        ],
      ]),
    }),
  ]);
  try {
    await responder.authenticated;
    if (initiator.reply[0] !== 14) throw new Error("Unexpected handshake reply.");
    const opened = new Promise<Stream>((resolve) => responder.onStream(resolve));
    const stream = initiator.openStream({ priority: "bulk" });
    const incoming = await opened;
    const messages = incoming.messages[Symbol.asyncIterator]();
    const source = Uint8Array.from({ length: 2048 }, (_, index) => index % 251);
    await stream.send(source);
    const message = await messages.next();
    if (
      message.done ||
      message.value.length !== source.length ||
      !source.every((value, index) => value === message.value[index]) ||
      sentFrames < 10
    ) {
      throw new Error("Unexpected message across rekey.");
    }
    return `handshake, stream, and rekey passed (${sentFrames} frames)`;
  } finally {
    initiator.close();
  }
}
