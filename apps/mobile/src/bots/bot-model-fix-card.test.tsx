import type { BotModelReadiness } from "@sigo/bots/contract";
import { Linking } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import { byTestID, press, render, textOf } from "../test/chat-harness.ts";
import { BotModelFixCard } from "./bot-model-fix-card.tsx";

vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());

afterEach(() => void vi.clearAllMocks());

const signIn: BotModelReadiness = {
  state: "sign_in_required",
  codingPlan: "codex",
  fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
  checkedAt: 1,
};

function show(
  readiness: BotModelReadiness,
  props: Partial<Parameters<typeof BotModelFixCard>[0]> = {},
) {
  const onOpenModelSettings = vi.fn();
  const onSignIn = vi.fn();
  const root = render(
    <BotModelFixCard
      botName="Iris"
      runtime="cloud"
      readiness={readiness}
      onOpenModelSettings={onOpenModelSettings}
      onSignIn={onSignIn}
      signingIn={false}
      {...props}
    />,
  );
  return { root, onOpenModelSettings, onSignIn };
}

describe("BotModelFixCard (ModelNeededCard)", () => {
  it("leads to the guide of an agent that is missing, or to another model", async () => {
    const { root, onOpenModelSettings } = show({
      state: "not_found",
      codingPlan: "codex",
      fix: {
        kind: "install",
        codingPlan: "codex",
        command: "npm install -g @openai/codex",
        guideUrl: "https://developers.openai.com/codex/cli",
      },
      checkedAt: 1,
    });
    expect(textOf(root.container)).toContain("Codex is not on the cloud computer yet");
    await press(root, "Install guide");
    expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(
      "https://developers.openai.com/codex/cli",
    );
    await press(root, "Use another model");
    expect(onOpenModelSettings).toHaveBeenCalledOnce();
  });

  it("signs in to the plan of the Bot, once", async () => {
    const { root, onSignIn } = show(signIn);
    await press(root, "Sign in");
    expect(onSignIn).toHaveBeenCalledExactlyOnceWith("codex");
    // Another tap would open another terminal.
    const opening = show(signIn, { signingIn: true });
    expect(byTestID(opening.root, "bot-chat-model-fix-sign_in").props.disabled).toBe(true);
  });

  it("opens the billing page of a provider without credit, and the models where there is none", async () => {
    const credit = {
      kind: "add_credit",
      credentialId: "cred_1",
      providerName: "Anthropic",
    } as const;
    const limited = { state: "limit_reached", credentialId: "cred_1", checkedAt: 1 } as const;
    const billingUrl = "https://console.anthropic.com/settings/billing";
    const paid = show({ ...limited, fix: { ...credit, billingUrl } });
    await press(paid.root, "Add credit");
    expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(billingUrl);
    expect(paid.onOpenModelSettings).not.toHaveBeenCalled();

    const custom = show({ ...limited, fix: credit });
    await press(custom.root, "Use another model");
    expect(custom.onOpenModelSettings).toHaveBeenCalledOnce();
    expect(Linking.openURL).toHaveBeenCalledOnce();
  });
});
