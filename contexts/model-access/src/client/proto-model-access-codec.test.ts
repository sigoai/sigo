import {
  CodingPlanChoiceSchema,
  CodingPlanChoicesSchema,
  CodingPlanModelChoiceSchema,
  createProto as create,
  ModelSlotTargetSchema,
} from "@sigo/daemon-protocol";
import { describe, expect, test } from "vitest";

import {
  decodeProtoCodingPlanChoices,
  decodeProtoSlotTarget,
  encodeProtoSlotTarget,
} from "./proto-model-access-codec.ts";

describe("model-access proto codec (effort and coding plan choices)", () => {
  test("round-trips ModelSlotTarget effort cleanly", () => {
    const encoded = encodeProtoSlotTarget({
      mode: "subscription_cli",
      provider: "claude-agent-sdk",
      modelId: "opus",
      cliKind: "claude-code",
      effort: "xhigh",
    });
    expect(encoded.effort).toBe("xhigh");

    const decoded = decodeProtoSlotTarget(create(ModelSlotTargetSchema, encoded));
    expect(decoded).toEqual({
      mode: "subscription_cli",
      provider: "claude-agent-sdk",
      modelId: "opus",
      cliKind: "claude-code",
      effort: "xhigh",
    });

    const withoutEffort = decodeProtoSlotTarget(
      create(ModelSlotTargetSchema, {
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "default",
        cliKind: "codex",
      }),
    );
    expect(withoutEffort.effort).toBeUndefined();
  });

  test("decodes codingPlanChoices preserving hasEfforts presence", () => {
    const codex = decodeProtoCodingPlanChoices(
      create(CodingPlanChoicesSchema, {
        codingPlan: "codex",
        models: [
          create(CodingPlanModelChoiceSchema, {
            value: "gpt-a",
            name: "GPT A",
            description: "Fast model",
            hasEfforts: true,
            efforts: [
              create(CodingPlanChoiceSchema, {
                value: "low",
                name: "low",
                description: "low effort",
              }),
            ],
          }),
          create(CodingPlanModelChoiceSchema, {
            value: "gpt-none",
            name: "GPT None",
            hasEfforts: true,
            efforts: [],
          }),
        ],
        efforts: [
          create(CodingPlanChoiceSchema, {
            value: "low",
            name: "low",
            description: "low effort",
          }),
        ],
      }),
    );
    expect(codex).toEqual({
      codingPlan: "codex",
      models: [
        {
          value: "gpt-a",
          name: "GPT A",
          description: "Fast model",
          efforts: [{ value: "low", name: "low", description: "low effort" }],
        },
        {
          value: "gpt-none",
          name: "GPT None",
          efforts: [],
        },
      ],
      efforts: [{ value: "low", name: "low", description: "low effort" }],
    });

    const claude = decodeProtoCodingPlanChoices(
      create(CodingPlanChoicesSchema, {
        codingPlan: "claude-code",
        models: [
          create(CodingPlanModelChoiceSchema, {
            value: "opus",
            name: "Opus",
            description: "Most capable",
            hasEfforts: false,
            efforts: [],
          }),
        ],
        efforts: [create(CodingPlanChoiceSchema, { value: "high", name: "High" })],
      }),
    );
    expect(claude.models[0]?.efforts).toBeUndefined();
  });
});
