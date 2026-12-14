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

  test("No model points at model settings", () => {
    expect(readinessFixCopy(at("no_model", { kind: "open_model_settings" }), where)).toEqual({
      title: "Iris has no model yet",
      body: "No coding plan is ready on the cloud computer. Sign in to one, or add an API key, and Iris can answer.",
      actions: [{ kind: "open_model_settings", label: "Open model settings", primary: true }],
    });
  });

  test("Not found shows the install command and the install guide", () => {
    const copy = readinessFixCopy(
      at("not_found", {
        kind: "install",
        codingPlan: "codex",
        command: "npm install -g @openai/codex",
        guideUrl: "https://developers.openai.com/codex/cli",
      }),
      where,
    );
    expect(copy).toEqual({
      title: "Codex is not installed on the cloud computer",
      body: "Install it, then come back. Sigo notices on its own; there is nothing to rescan.",
      command: "npm install -g @openai/codex",
      copiedNotice: "Copied the install command.",
      actions: [
        { kind: "open_model_settings", label: "Choose another model", primary: false },
        { kind: "install_guide", label: "Install guide", primary: true },
      ],
    });
  });

  test("Sign in required names the agent's own login command", () => {
    const copy = readinessFixCopy(
      at("sign_in_required", { kind: "sign_in", codingPlan: "codex", command: "codex login" }),
      where,
    );
    expect(copy?.title).toBe("Codex needs you to sign in");
    expect(copy?.body).toBe(
      "Sign in opens a terminal on the cloud computer running codex login. Iris is ready as soon as it finishes.",
    );
    expect(copy?.actions.map((action) => [action.label, action.primary])).toEqual([
      ["Choose another model", false],
      ["Sign in", true],
    ]);
  });

  test("Limit reached names the reset time and offers another model", () => {
    const copy = readinessFixCopy(
      { ...at("limit_reached", { kind: "wait_for_reset", resetsAt: 1 }), codingPlan: "codex" },
      where,
    );
    expect(copy).toEqual({
      title: "Codex limit reached until 14:30",
      body: "Your Codex plan resets at 14:30. Wait until then, or switch Iris to another model now.",
      note: "Resets at 14:30",
      actions: [{ kind: "open_model_settings", label: "Choose another model", primary: true }],
    });
  });

  test("a rejected key names the provider and offers Replace key", () => {
    const copy = readinessFixCopy(at("credential_rejected", { kind: "replace_key" }), {
      ...where,
      providerName: "Anthropic",
    });
    expect(copy?.title).toBe("Anthropic rejected Iris's API key");
    expect(copy?.actions.map((action) => action.label)).toEqual([
      "Choose another model",
      "Replace key",
    ]);
  });

  test("an out-of-credit key names the provider and offers Add credit with its billing link", () => {
    const copy = readinessFixCopy(
      at("limit_reached", {
        kind: "add_credit",
        credentialId: "cred-1",
        providerName: "Anthropic",
        billingUrl: "https://console.anthropic.com/settings/billing",
      }),
      where,
    );
    expect(copy).toEqual({
      title: "Iris paused: your Anthropic account is out of credit",
      body: "Anthropic bills you directly, so Sigo can't top it up. Add credit there, or switch to another model.",
      actions: [
        { kind: "open_model_settings", label: "Choose another model", primary: false },
        {
          kind: "add_credit",
          label: "Add credit",
          primary: true,
          href: "https://console.anthropic.com/settings/billing",
        },
      ],
    });
  });

  test("an out-of-credit key without a billing URL falls back to choosing another model", () => {
    const copy = readinessFixCopy(
      at("limit_reached", { kind: "add_credit", providerName: "Custom endpoint" }),
      where,
    );
    expect(copy?.actions).toEqual([
      { kind: "open_model_settings", label: "Choose another model", primary: true },
    ]);
  });

  test("the phone copy is shorter and two buttons say Other model", () => {
    const copy = readinessFixCopy(
      at("not_found", {
        kind: "install",
        codingPlan: "codex",
        command: "npm install -g @openai/codex",
        guideUrl: "https://developers.openai.com/codex/cli",
      }),
      { ...where, compact: true },
    );
    expect(copy?.title).toBe("Codex is not installed");
    expect(copy?.body).toBe("Install it on the cloud computer. Sigo notices on its own.");
    expect(copy?.actions[0]?.label).toBe("Other model");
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
