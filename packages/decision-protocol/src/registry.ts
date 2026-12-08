import { createHash } from "node:crypto";

import type {
  AnyDecisionKindSpec,
  DecisionAnswerValidation,
  DecisionKindRegistry,
  DecisionKindSpec,
} from "./types.ts";

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(",")}}`;
}

/** Compute a deterministic SHA-256 hex digest for DecisionCard intent deduplication. */
export function computeIntentHash(input: unknown): string {
  return createHash("sha256").update(canonicalizeJson(input)).digest("hex");
}

/** Helper to define a strongly typed DecisionKindSpec with full type inference. */
export function defineDecisionKind<K extends string, TPayload, TAnswer>(
  spec: DecisionKindSpec<K, TPayload, TAnswer>,
): DecisionKindSpec<K, TPayload, TAnswer> {
  return spec;
}

/** Create an open, domain-agnostic registry for DecisionCard kind specifications. */
export function createDecisionKindRegistry(): DecisionKindRegistry {
  const specs = new Map<string, AnyDecisionKindSpec>();

  return {
    register<K extends string, TPayload, TAnswer>(
      spec: DecisionKindSpec<K, TPayload, TAnswer>,
    ): void {
      if (specs.has(spec.kind)) {
        throw new Error(`DecisionKindSpec already registered: "${spec.kind}"`);
      }
      const erased: AnyDecisionKindSpec = {
        kind: spec.kind,
        payloadSchema: spec.payloadSchema,
        answerSchema: spec.answerSchema,
        ...(spec.defaultTtlMs !== undefined && { defaultTtlMs: spec.defaultTtlMs }),
        ...(spec.validateAnswer !== undefined && {
          validateAnswer(payload: unknown, answer: unknown): DecisionAnswerValidation {
            const parsedPayload = spec.payloadSchema.safeParse(payload);
            const parsedAnswer = spec.answerSchema.safeParse(answer);
            if (!parsedPayload.success || !parsedAnswer.success) {
              return { ok: false, reason: "Payload or answer failed schema validation." };
            }
            return spec.validateAnswer
              ? spec.validateAnswer(parsedPayload.data, parsedAnswer.data)
              : { ok: true };
          },
        }),
      };
      specs.set(spec.kind, erased);
    },
    get(kind: string): AnyDecisionKindSpec | undefined {
      return specs.get(kind);
    },
    list(): readonly AnyDecisionKindSpec[] {
      return Array.from(specs.values());
    },
  };
}
