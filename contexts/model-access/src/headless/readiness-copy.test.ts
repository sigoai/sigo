import { describe, expect, test } from "vitest";

import type { ModelReadiness } from "../contract.ts";
import {
  READINESS_DOT_CLASSES,
  botComputerName,
  botModelTypeOf,
  readinessAction,
  readinessCheckedNote,
  readinessFixCopy,
  readinessLabel,
  readinessTone,
} from "./readiness-copy.ts";

const at = (state: ModelReadiness["state"], fix: ModelReadiness["fix"]): ModelReadiness => ({
  state,
  fix,
  checkedAt: 1,
});

describe("Model readiness copy (decision 0122)", () => {
  test("labels every readiness with its decision 0122 name", () => {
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
    expect(
      readinessLabel(
        at("limit_reached", {
          kind: "add_credit",
          providerName: "Anthropic",
          billingUrl: "https://console.anthropic.com/settings/billing",
        }),
      ),
    ).toBe("Out of credit");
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
    expect(readinessAction({ kind: "add_credit" })).toBe("Add credit");
    expect(readinessAction({ kind: "wait_for_reset", resetsAt: null })).toBeUndefined();
    expect(readinessAction(null)).toBeUndefined();
  });
});

describe("fix card copy in the composer position (decision 0122)", () => {
  const where = { botName: "Iris", computerName: "the cloud computer", formatTime: () => "14:30" };

  test("Ready has no fix card", () => {
    expect(readinessFixCopy(at("ready", null), where)).toBeUndefined();
  });

  test("No model asks for one", () => {
    expect(readinessFixCopy(at("no_model", { kind: "open_model_settings" }), where)).toEqual({
      title: "Iris needs a model",
      body: "Use a plan you already pay for, or paste a key.",
      actions: [{ kind: "open_model_settings", label: "Choose a model", primary: true }],
    });
  });

  test("an agent that is not installed leads to its guide", () => {
    const install = {
      kind: "install",
      codingPlan: "codex",
      guideUrl: "https://developers.openai.com/codex/cli",
    } as const;
    expect(readinessFixCopy(at("not_found", install), where)).toEqual({
      title: "Codex is not on the cloud computer yet",
      body: "Iris goes on by itself once it is installed.",
      actions: [
        { kind: "open_model_settings", label: "Use another model", primary: false },
        { kind: "install_guide", label: "Install guide", primary: true },
      ],
    });
  });

  test("a plan that is not signed in offers Sign in", () => {
    const copy = readinessFixCopy(
      at("sign_in_required", { kind: "sign_in", codingPlan: "codex", command: "codex login" }),
      where,
    );
    expect(copy?.title).toBe("Codex needs you to sign in");
    expect(copy?.actions.map((action) => [action.label, action.primary])).toEqual([
      ["Use another model", false],
      ["Sign in", true],
    ]);
  });

  test("a plan that is used up names the time it is back, when that is known", () => {
    const usedUp = (resetsAt: number | null) =>
      readinessFixCopy(
        { ...at("limit_reached", { kind: "wait_for_reset", resetsAt }), codingPlan: "codex" },
        where,
      );
    expect(usedUp(1)).toEqual({
      title: "Your Codex plan is used up until 14:30",
      body: "Iris goes on then, or now with another model.",
      actions: [{ kind: "open_model_settings", label: "Use another model", primary: true }],
    });
    expect(usedUp(null)?.title).toBe("Your Codex plan is used up for now");
  });

  test("a rejected key names the provider and offers Replace key", () => {
    const copy = readinessFixCopy(at("credential_rejected", { kind: "replace_key" }), {
      ...where,
      providerName: "Anthropic",
    });
    expect(copy?.title).toBe("Anthropic rejected the key");
    expect(copy?.actions.map((action) => action.label)).toEqual([
      "Use another model",
      "Replace key",
    ]);
  });

  test("a key without credit offers Add credit only when there is a place to add it", () => {
    const billingUrl = "https://console.anthropic.com/settings/billing";
    const empty = (link: { readonly billingUrl?: string }) =>
      readinessFixCopy(
        at("limit_reached", { kind: "add_credit", providerName: "Anthropic", ...link }),
        where,
      );
    expect(empty({ billingUrl })).toEqual({
      title: "Anthropic has no credit left",
      body: "Iris goes on when you add some there, or now with another model.",
      actions: [
        { kind: "open_model_settings", label: "Use another model", primary: false },
        { kind: "add_credit", label: "Add credit", primary: true, href: billingUrl },
      ],
    });
    expect(empty({})?.actions).toEqual([
      { kind: "open_model_settings", label: "Use another model", primary: true },
    ]);
  });
});

describe("shared Bot model settings helpers (decision 0122)", () => {
  test("names the computer a Bot runs on as a sentence object", () => {
    expect(botComputerName("cloud")).toBe("the cloud computer");
    expect(botComputerName("local")).toBe("this computer");
    expect(botComputerName(undefined)).toBe("this computer");
  });

  test("says how long ago readiness was checked", () => {
    const now = 10 * 60 * 60_000;
    expect(readinessCheckedNote(null, now)).toBe("not checked yet");
    expect(readinessCheckedNote(now - 20_000, now)).toBe("just now");
    expect(readinessCheckedNote(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(readinessCheckedNote(now - 3 * 60 * 60_000, now)).toBe("3 h ago");
  });

  test("groups a Bot model mode into the three model types", () => {
    expect(botModelTypeOf("byok_api")).toBe("byok_api");
    expect(botModelTypeOf("custom_https")).toBe("custom_https");
    expect(botModelTypeOf("subscription_cli")).toBe("plan");
    expect(botModelTypeOf(undefined)).toBe("plan");
  });

  test("maps every readiness tone to its dot style", () => {
    expect(READINESS_DOT_CLASSES).toEqual({
      done: "bg-status-done",
      attention: "bg-status-attention",
      absent: "border border-fg-subtle",
      danger: "bg-danger",
    });
  });
});
