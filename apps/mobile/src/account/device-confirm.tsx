import { formatUserCode, normalizeUserCode, type DeviceReview } from "@sigo/accounts/contract";
import { deviceReviewQueryOptions, useDeviceReviewDecision } from "@sigo/accounts/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";

import { Button, Callout, Card, Field, IconHero } from "../ui/index.ts";
import { accountApi, AccountSessionExpired } from "./account-api.ts";
import { ComputersScrollView } from "./computers-scroll.tsx";

// Confirm `sigo computer link --device-code` on mobile: enter the device code shown in the computer's Terminal, then approve or deny after verification.
// No dedicated board (the IOSStateNoMachine footnote points here); reuses Web confirmation copy and iOS grouped styling.

type Step =
  | { kind: "enter"; error?: string }
  | { kind: "confirm"; code: string; error?: string }
  | { kind: "done"; approved: boolean };

const SESSION_EXPIRED = "Sign-in expired. Go back to My computers and sign in again.";

/** Prompt for a failed request: expired sessions require signing in again; other errors (network, timeout, service failure) show `fallback`. */
function failureMessage(error: unknown, fallback: string): string {
  if (error instanceof AccountSessionExpired) return SESSION_EXPIRED;
  // Fetch network failures, timeouts, and service errors are all Error instances; non-Error throws are outside this handler's scope.
  if (error instanceof Error) return fallback;
  throw error;
}

/** Reads the device code (which claims it for the current Account): proceeds to confirmation if valid, otherwise stays on entry with the reason. */
async function review(code: string, read: Promise<DeviceReview | null>): Promise<Step> {
  try {
    const result = await read;
    if (!result)
      return {
        kind: "enter",
        error:
          "This device code is invalid or expired. Run sigo computer link --device-code again on the computer.",
      };
    if (result.status !== "pending")
      return { kind: "enter", error: "This device code has already been confirmed or denied." };
    return { kind: "confirm", code };
  } catch (error) {
    return {
      kind: "enter",
      error: failureMessage(error, "Could not reach the account service. Please try again later."),
    };
  }
}

async function decide(code: string, approve: boolean, write: Promise<void>): Promise<Step> {
  try {
    await write;
    return { kind: "done", approved: approve };
  } catch (error) {
    return {
      kind: "confirm",
      code,
      error: failureMessage(
        error,
        "Could not submit your decision. The device code may have expired. Please enter it again.",
      ),
    };
  }
}

export function DeviceConfirmScreen({
  service,
  accountName,
  onDone,
}: {
  service: URL;
  accountName: string;
  onDone: () => void;
}) {
  const [input, setInput] = useState("");
  const [step, setStep] = useState<Step>({ kind: "enter" });
  const [busy, setBusy] = useState<"review" | "approve" | "deny">();
  const code = normalizeUserCode(input);
  const queryClient = useQueryClient();
  const api = accountApi(service);
  const decisionCode = step.kind === "confirm" ? step.code : "";
  const decision = useDeviceReviewDecision(service.origin, decisionCode, (choice) =>
    api.decideDevice(decisionCode, choice),
  );

  function run(kind: "review" | "approve" | "deny", task: Promise<Step>) {
    setBusy(kind);
    void task.then((next) => {
      setStep(next);
      setBusy(undefined);
    });
  }

  if (step.kind === "done")
    return (
      <ComputersScrollView
        className="bg-surface-grouped"
        contentContainerClassName="gap-8 p-6"
        testID="device-confirm-done"
      >
        <IconHero
          icon={step.approved ? "checkmark-circle-outline" : "close-circle-outline"}
          tone={step.approved ? "success" : "neutral"}
          size="lg"
          title={step.approved ? "Confirmed" : "Denied"}
        >
          {step.approved
            ? "Return to your terminal and sigo computer link --device-code will finish automatically. The computer will appear in My computers once online."
            : "This computer will not be linked to your account."}
        </IconHero>
        <Button full size="large" variant="secondary" onPress={onDone}>
          Back to My computers
        </Button>
      </ComputersScrollView>
    );

  if (step.kind === "confirm")
    return (
      <ComputersScrollView
        className="bg-surface-grouped"
        contentContainerClassName="gap-6 p-4"
        testID="device-confirm"
      >
        <IconHero icon="laptop-outline" tone="accent" size="lg" title="Confirm computer sign-in">
          The computer running sigo computer link --device-code will be linked to {accountName}'s
          account. Verify the device code shown in the terminal:
        </IconHero>
        <Card pad="xl" radius="grouped" className="items-center">
          <Text
            accessibilityLabel={`Device code ${formatUserCode(step.code).split("").join(" ")}`}
            className="text-display tracking-widest text-fg font-mono-semibold"
          >
            {formatUserCode(step.code)}
          </Text>
        </Card>
        {step.error !== undefined && (
          <Callout tone="destructive" alert>
            {step.error}
          </Callout>
        )}
        <View className="gap-2.5">
          <Button
            full
            size="large"
            loading={busy === "approve"}
            disabled={!!busy}
            onPress={() => run("approve", decide(step.code, true, decision.mutateAsync("approve")))}
          >
            Confirm sign-in
          </Button>
          <Button
            full
            size="large"
            variant="outline"
            loading={busy === "deny"}
            disabled={!!busy}
            onPress={() => run("deny", decide(step.code, false, decision.mutateAsync("deny")))}
          >
            Not me, deny
          </Button>
        </View>
        <Text className="px-2 text-label text-fg-subtle">
          If the device code does not match your terminal or you did not run this command, choose
          deny.
        </Text>
      </ComputersScrollView>
    );

  function submit() {
    if (!code || busy) return;
    const options = deviceReviewQueryOptions(service.origin, code, (signal) =>
      api.readDeviceReview(code, signal),
    );
    run("review", review(code, queryClient.fetchQuery({ ...options, staleTime: 0 })));
  }
  return (
    <ComputersScrollView
      className="bg-surface-grouped"
      contentContainerClassName="gap-6 p-4"
      testID="device-code-entry"
    >
      <IconHero icon="terminal-outline" tone="accent" size="lg" title="Confirm computer sign-in">
        Run sigo computer link --device-code on the computer and enter the device code shown in the
        terminal.
      </IconHero>
      <Field
        label="Device code"
        value={input}
        onChangeText={setInput}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        maxLength={9}
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      {step.error !== undefined && (
        <Callout tone="destructive" alert testID="device-code-error">
          {step.error}
        </Callout>
      )}
      <Button
        full
        size="large"
        loading={busy === "review"}
        disabled={!code || !!busy}
        onPress={submit}
      >
        Continue
      </Button>
    </ComputersScrollView>
  );
}
