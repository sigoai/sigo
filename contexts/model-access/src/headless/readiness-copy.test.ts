import { describe, expect, test } from "vitest";

import type { ModelReadiness } from "../contract.ts";
import { readinessAction, readinessLabel, readinessTone } from "./readiness-copy.ts";

const at = (state: ModelReadiness["state"], fix: ModelReadiness["fix"]): ModelReadiness => ({
  state,
  fix,
  checkedAt: 1,
});

describe("Model readiness copy (decision 0119)", () => {
  test("labels every readiness with its decision 0119 name", () => {
    expect(readinessLabel(at("ready", null))).toBe("Ready");
    expect(readinessLabel(at("no_model", { kind: "open_model_settings" }))).toBe("No model");
    expect(
      readinessLabel(
        at("not_found", { kind: "install", codingPlan: "codex", guideUrl: "https://x.dev" }),
      ),
    ).toBe("Not found");
    expect(
      readinessLabel(
        at("sign_in_required", { kind: "sign_in", codingPlan: "codex", command: "codex login" }),
      ),
    ).toBe("Sign in required");
    expect(readinessLabel(at("credential_rejected", { kind: "replace_key" }))).toBe("Key rejected");
  });

  test("a reached limit names its reset time when the agent gave one", () => {
    const resetsAt = new Date(2026, 11, 11, 14, 30).getTime();
    const formatTime = (ms: number) =>
      `${new Date(ms).getHours()}:${String(new Date(ms).getMinutes()).padStart(2, "0")}`;
    expect(
      readinessLabel(at("limit_reached", { kind: "wait_for_reset", resetsAt }), formatTime),
    ).toBe("Limit reached · resets 14:30");
    expect(
      readinessLabel(at("limit_reached", { kind: "wait_for_reset", resetsAt: null }), formatTime),
    ).toBe("Limit reached");
  });

  test("maps tones and the one fix action a row offers", () => {
    expect(readinessTone("ready")).toBe("done");
    expect(readinessTone("sign_in_required")).toBe("attention");
    expect(readinessTone("not_found")).toBe("absent");
    expect(readinessTone("credential_rejected")).toBe("danger");
    expect(
      readinessAction({ kind: "install", codingPlan: "codex", guideUrl: "https://x.dev" }),
    ).toBe("Install guide");
    expect(readinessAction({ kind: "sign_in", codingPlan: "codex", command: "codex login" })).toBe(
      "Sign in",
    );
    expect(readinessAction({ kind: "replace_key" })).toBe("Replace key");
    expect(readinessAction({ kind: "wait_for_reset", resetsAt: null })).toBeUndefined();
    expect(readinessAction(null)).toBeUndefined();
  });
});
