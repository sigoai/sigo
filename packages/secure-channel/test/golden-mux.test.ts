import { committedVectors, readVectors } from "@sigo/golden-vectors/io";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { closeReason, codeOf, muxErrorVectors } from "./golden/mux-errors.ts";
import {
  MUX_SCENARIOS,
  MUX_VECTORS,
  type MuxStep,
  muxScenarioVector,
  runScenario,
} from "./golden/mux-vectors.ts";

const hex = z.string().regex(/^(?:[0-9a-f]{2})*$/);
const actor = z.enum(["initiator", "responder"]);
const message = z.union([
  z.object({ hex }),
  z.object({ length: z.number().int().positive(), pattern: z.literal("index-mod-251") }),
]);
const stepSchema: z.ZodType<MuxStep> = z.discriminatedUnion("op", [
  z.object({
    actor,
    op: z.literal("open"),
    stream: z.number().int().positive(),
    priority: z.enum([
      "control",
      "interactive-terminal",
      "metadata",
      "background-terminal",
      "bulk",
    ]),
    compressible: z.boolean(),
    metadata: hex,
  }),
  z.object({ actor, op: z.enum(["send", "read"]), stream: z.number().int().positive(), message }),
  z.object({
    actor,
    op: z.enum(["read-end", "close", "reset"]),
    stream: z.number().int().positive(),
  }),
]);
const wireFrame = z.union([
  z.object({ frame: hex, compressed: z.literal(true).optional() }),
  z.object({ length: z.number().int().positive(), head: hex, sha256: hex }),
]);
const fileSchema = z.object({
  scenarios: z.array(
    z.object({
      name: z.string(),
      steps: z.array(stepSchema),
      wire: z.object({ initiator: z.array(wireFrame), responder: z.array(wireFrame) }),
    }),
  ),
  errors: z.array(z.object({ name: z.string(), frames: z.array(hex), error: z.string() })),
});

function vectors() {
  return fileSchema.parse(readVectors(MUX_VECTORS));
}

describe("secure channel mux golden vectors", () => {
  test("the committed file matches the generator", async () => {
    const scenarios = [];
    for (const scenario of MUX_SCENARIOS) scenarios.push(await muxScenarioVector(scenario));
    const generated = {
      description:
        "Mux frames (packages/secure-channel/PROTOCOL.md, Transport): scripted operations on an initiator and a responder session and the frames each side sends, in order. Frames over 1,024 bytes are stored as length, first 32 bytes, and SHA-256. Compressed DATA payloads are informative: compare lengths and the inflated message, not DEFLATE bytes. Error vectors deliver initiator frames to a fresh responder.",
      scenarios,
      errors: await muxErrorVectors(),
    };
    expect(committedVectors(MUX_VECTORS, generated)).toEqual(generated);
  });

  test.each(MUX_SCENARIOS.map(({ name }) => name))("replays %s", async (name) => {
    const scenario = vectors().scenarios.find((item) => item.name === name);
    expect(scenario).toBeDefined();
    if (!scenario) return;
    expect(await runScenario(scenario.steps)).toEqual(scenario.wire);
  });

  test("every malformed frame sequence closes the session with its code", async () => {
    const { errors } = vectors();
    expect(errors.length).toBeGreaterThan(20);
    for (const vector of errors)
      expect({ name: vector.name, error: codeOf(await closeReason(vector.frames)) }).toEqual({
        name: vector.name,
        error: vector.error,
      });
  });
});
