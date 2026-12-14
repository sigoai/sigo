import { ModelAccessRequestError } from "@sigo/model-access/client";
import type {
  CodingPlanReadiness,
  ConnectModelCredentialRequest,
  ConnectModelCredentialResponse,
  ModelReadiness,
} from "@sigo/model-access/contract";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { AddProviderDialog } from "./add-provider-dialog.tsx";

const connectMutate = vi.fn();
const updateSlotsMutate = vi.fn();
const signInStart = vi.fn();

vi.mock("../model-access-api.ts", () => ({
  ModelAccessRequestError,
  useModelAccessMutations: () => ({
    connectCredential: { mutate: connectMutate, isPending: false },
    updateSlots: { mutate: updateSlotsMutate, isPending: false },
    detectClis: { mutate: vi.fn(), isPending: false },
    upsertCredential: { mutate: vi.fn(), isPending: false },
    deleteCredential: { mutate: vi.fn(), isPending: false },
    clearQuota: { mutate: vi.fn(), isPending: false },
    signIn: { mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock("../use-coding-plan-sign-in.ts", () => ({
  useCodingPlanSignIn: () => ({ start: signInStart, pending: false }),
}));

function plan(
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return { codingPlan, displayName, readiness: { ...readiness, checkedAt: 1 } };
}

const CODING_PLANS: readonly CodingPlanReadiness[] = [
  plan("claude-code", "Claude Code", {
    state: "sign_in_required",
    codingPlan: "claude-code",
    fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
  }),
  plan("codex", "Codex", { state: "ready", codingPlan: "codex", fix: null }),
  plan("antigravity", "Antigravity", {
    state: "not_found",
    codingPlan: "antigravity",
    fix: {
      kind: "install",
      codingPlan: "antigravity",
      guideUrl: "https://antigravity.google/download",
    },
  }),
];

beforeEach(() => {
  connectMutate.mockReset();
  updateSlotsMutate.mockReset();
  signInStart.mockReset();
});

describe("AddProviderDialog (DeskAddProvider, SIGO-803)", () => {
  test("walks through list -> wrong provider switch -> failed invalid_key -> valid key -> connected", () => {
    const onOpenChange = vi.fn();
    render(
      <AddProviderDialog
        open
        onOpenChange={onOpenChange}
        environmentId="env_local"
        computerName="leendeMacBook-Pro"
        botId="bot_iris"
        botName="Iris"
        codingPlans={CODING_PLANS}
        credentials={[]}
      />,
    );

    // 1. Grouped provider list is shown.
    expect(screen.getByRole("heading", { name: "Add provider" })).toBeTruthy();
    expect(screen.getByText("Coding plans · use a subscription you already pay for")).toBeTruthy();
    expect(screen.getByText("API keys · your provider bills you per token")).toBeTruthy();
    expect(screen.getByText("Self-hosted")).toBeTruthy();

    // 2. Select Anthropic -> one-field key form with disabled submit.
    fireEvent.click(screen.getByRole("button", { name: /^Anthropic Claude models/i }));
    expect(screen.getByRole("heading", { name: "Connect Anthropic" })).toBeTruthy();
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Verify and connect" });
    expect(submit.disabled).toBe(true);

    // 3. Paste an OpenRouter key -> wrong-provider hint appears, submit stays disabled.
    const input = screen.getByLabelText("API key");
    fireEvent.change(input, { target: { value: "sk-or-v1-test-openrouter-91d0" } });
    expect(screen.getByText(/This looks like an/i)).toBeTruthy();
    expect(submit.disabled).toBe(true);

    // 4. Switch to OpenRouter -> keeps key and enables submit; back & re-select Anthropic.
    fireEvent.click(screen.getByRole("button", { name: "Connect OpenRouter" }));
    expect(screen.getByRole("heading", { name: "Connect OpenRouter" })).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Verify and connect" }).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Back to providers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Anthropic Claude models/i }));

    // 5. Submit an invalid Anthropic key -> verifying state -> single-line danger error.
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "sk-ant-api03-bad-key-0000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));
    expect(
      screen.getByText(/leendeMacBook-Pro is sending a one-token test to api\.anthropic\.com/i),
    ).toBeTruthy();

    const [, firstHandlers] = connectMutate.mock.calls[0] as [
      ConnectModelCredentialRequest,
      { onError: (error: unknown) => void },
    ];
    act(() => {
      firstHandlers.onError(
        new ModelAccessRequestError(
          "invalid_key",
          "The provider did not accept this API key.",
          422,
        ),
      );
    });
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Anthropic didn't accept this key.")).toBeTruthy();
    expect(within(alert).getByRole("link", { name: "Open console" })).toBeTruthy();
    expect(screen.getByLabelText("API key").getAttribute("aria-invalid")).toBe("true");

    // 6. Replace with valid key and submit -> connected confirmation with Bot name & model picker.
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "sk-ant-api03-valid-key-4f2a" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and connect" }));

    const [secondReq, secondHandlers] = connectMutate.mock.calls[1] as [
      ConnectModelCredentialRequest,
      { onSuccess: (response: ConnectModelCredentialResponse) => void },
    ];
    expect(secondReq).toEqual({
      provider: "anthropic",
      apiKey: "sk-ant-api03-valid-key-4f2a",
      modelId: "claude-sonnet-4-6",
      botId: "bot_iris",
    });

    act(() => {
      secondHandlers.onSuccess({
        credential: {
          id: "cred_anth_1",
          environmentId: "env_local",
          label: "Anthropic",
          provider: "anthropic",
          mode: "byok_api",
          modelId: "claude-sonnet-4-6",
          keyHint: "sk-a...4f2a",
          keyLast4: "4f2a",
          status: "ok",
          checkedAt: 1,
          protocol: "anthropic-messages",
          verifiedAt: 1,
          createdAt: 1,
          updatedAt: 1,
        },
        slots: {
          botId: "bot_iris",
          brain: {
            mode: "byok_api",
            provider: "anthropic",
            modelId: "claude-sonnet-4-6",
            credentialId: "cred_anth_1",
          },
          routineCheap: {
            mode: "byok_api",
            provider: "anthropic",
            modelId: "claude-sonnet-4-6",
            credentialId: "cred_anth_1",
          },
          updatedAt: 1,
        },
        readiness: { state: "ready", credentialId: "cred_anth_1", fix: null, checkedAt: 1 },
      });
    });

    expect(screen.getByRole("heading", { name: "Anthropic connected" })).toBeTruthy();
    expect(
      screen.getByText(
        "The key works on leendeMacBook-Pro. Iris now thinks with Claude Sonnet 4.6.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Model for Iris")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
