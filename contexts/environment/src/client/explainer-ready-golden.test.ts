import {
  createProto,
  decodeProto,
  encodeProto,
  EnvironmentExplainerReadySchema,
  StreamEnvironmentResponseSchema,
} from "@sigo/daemon-protocol";
import { committedVectors, fromHex, readVectors, toHex } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { decodeProtoEnvironmentStreamEvent } from "./proto-stream.ts";

const VECTORS = "environment/explainer-ready.json";

const eventSchema = z.object({
  explainerId: z.string(),
  version: z.number(),
  title: z.string(),
  coreId: z.string(),
  terminalId: z.string(),
  publishedAtMs: z.number(),
  hasThumbnail: z.boolean().optional(),
});
const fileSchema = z.array(
  z.object({ name: z.string(), wireHex: z.string(), expected: eventSchema }),
);

const EVENTS: readonly { name: string; expected: z.infer<typeof eventSchema> }[] = [
  {
    name: "with a thumbnail",
    expected: {
      explainerId: "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10",
      version: 3,
      title: "How a terminal reaches your phone",
      coreId: "core-1",
      terminalId: "term-7",
      publishedAtMs: 1_766_448_000_000,
      hasThumbnail: true,
    },
  },
  {
    name: "without a thumbnail",
    expected: {
      explainerId: "0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10",
      version: 1,
      title: "终端如何到达手机",
      coreId: "core-1",
      terminalId: "term-7",
      publishedAtMs: 1_766_448_000_001,
      hasThumbnail: false,
    },
  },
  {
    name: "from a service that does not say",
    expected: {
      explainerId: "7d1c9a52-84de-4c0c-8a55-0f7f2f6f5b21",
      version: 1,
      title: "Retry policy",
      coreId: "core-2",
      terminalId: "term-1",
      publishedAtMs: 1_766_448_000_002,
    },
  },
];

function encode({ hasThumbnail, ...event }: z.infer<typeof eventSchema>): string {
  return toHex(
    encodeProto(
      StreamEnvironmentResponseSchema,
      createProto(StreamEnvironmentResponseSchema, {
        event: {
          case: "explainerReady",
          value: createProto(EnvironmentExplainerReadySchema, {
            ...event,
            ...(hasThumbnail !== undefined && { hasThumbnail }),
          }),
        },
      }),
    ),
  );
}

describe("ready Explainer events", () => {
  test("the committed file matches the wire format", () => {
    const generated = EVENTS.map(({ name, expected }) => ({
      name,
      wireHex: encode(expected),
      expected,
    }));
    expect(committedVectors(VECTORS, generated)).toEqual(generated);
  });

  test("a client that does not know the event skips it and keeps the stream", () => {
    for (const { wireHex } of fileSchema.parse(readVectors(VECTORS))) {
      const response = decodeProto(StreamEnvironmentResponseSchema, fromHex(wireHex));
      expect(decodeProtoEnvironmentStreamEvent(response)).toBeUndefined();
    }
  });
});
