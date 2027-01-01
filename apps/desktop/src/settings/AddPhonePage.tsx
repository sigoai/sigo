import { type Accessor, cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import { type AccountSnapshot, type PhonePairingSnapshot, SigoAddPhone } from "sigo-native";

import { ConnectSteps } from "../account/ConnectSteps.tsx";
import { Icon, SettingsButton } from "../ui/index.ts";
import { QrMatrix } from "../ui/QrMatrix.tsx";
import { phonePairingCopy } from "./add-phone-copy.ts";
import { createPhonePairing, type PhonePairingActions } from "./add-phone-model.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export interface AddPhonePageProps {
  readonly account?: Accessor<AccountSnapshot>;
  /** Leaving the window ends an attempt that no phone has answered (Decision 0161). */
  readonly windowOpen?: Accessor<boolean>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
  /** Replaced by fixtures. */
  readonly pairing?: PhonePairingActions;
}

/** A page inside Devices: one picture and one sentence at a time (`DeskAddPhone.dc.html`). */
export function AddPhonePage(props: AddPhonePageProps) {
  const back = () => props.onNavigateSection?.("devices");
  return (
    <SettingsPageFrame title="Add phone" backLabel="Back to Devices" onBack={back}>
      {() => ((props.windowOpen?.() ?? true) ? <AddPhoneStep {...props} onDone={back} /> : null)}
    </SettingsPageFrame>
  );
}

function formatCountdown(expiresAt: number, now: number): string {
  const remaining = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
}

function wallClock(): number {
  return Date.now();
}

/** A new code is a new step, so what went wrong with the last one goes away. */
function step(snapshot: PhonePairingSnapshot): string {
  return snapshot.phase === "pending" ? snapshot.code : snapshot.phase;
}

function AddPhoneStep(props: AddPhonePageProps & { readonly onDone: () => void }) {
  const pairing = props.pairing ?? createPhonePairing(props.account);
  const now = signal(wallClock());
  const answering = signal(false);
  /** Belongs to the code or step it happened on, and goes away with it. */
  const problem = signal({ step: "", text: "" });

  effect(() => {
    if (pairing.snapshot().phase !== "waiting") return;
    now.set(wallClock());
    const ticker = setInterval(() => now.set(wallClock()), 250);
    cleanup(() => clearInterval(ticker));
  });

  // Opening this page is the choice, so the code comes without a press (decision 0267). macOS asks
  // once before a code is made: after `Cancel` there only the button makes one, or it would ask forever.
  const wanted = signal(true);
  const ready = computed(() => pairing.snapshot().phase === "ready");
  effect(() => {
    if (!ready() || !untracked(wanted)) return;
    wanted.set(false);
    untracked(pairing.createCode);
  });

  /** A code past its time is not shown, even before the Host daemon says so. */
  const pastTime = computed(() => {
    const snapshot = pairing.snapshot();
    return snapshot.phase === "waiting" && now() >= snapshot.expiresAtMs;
  });
  const current = computed<PhonePairingSnapshot>(() =>
    pastTime() ? { phase: "checking" } : pairing.snapshot(),
  );
  const signingIn = () => props.account?.().phase === "signingIn";

  function signIn() {
    problem.set({ step: "", text: "" });
    const at = step(current());
    SigoAddPhone.signIn(signingIn()).catch(() =>
      problem.set({ step: at, text: "Couldn't open your browser. Open it, then try again" }),
    );
  }

  function answer(at: string, decision: () => Promise<boolean>) {
    if (answering()) return;
    answering.set(true);
    problem.set({ step: "", text: "" });
    const failed = () =>
      problem.set({ step: at, text: "That didn't go through. Try again, or look in Devices" });
    void decision()
      .then((done) => {
        if (!done) failed();
      }, failed)
      .finally(() => answering.set(false));
  }

  function actions(snapshot: PhonePairingSnapshot) {
    switch (snapshot.phase) {
      case "signedOut":
      case "sessionExpired":
      case "accountMismatch":
        return main(
          signingIn()
            ? "Open the browser again"
            : snapshot.phase === "signedOut"
              ? "Sign in"
              : "Sign in again",
          "desk-add-phone-sign-in",
          signIn,
        );
      case "linkRequired":
        return (
          <>
            <SettingsButton inset label="Check again" onPress={pairing.refresh} />
            {main("Link this computer", "desk-add-phone-link", pairing.linkComputer)}
          </>
        );
      case "reconnecting":
        return snapshot.retryAvailable
          ? main("Try again", "desk-add-phone-retry-status", pairing.retryStatus)
          : null;
      case "pending": {
        const { deviceId, code, expiresAtMs } = snapshot;
        return (
          <>
            <SettingsButton
              inset
              testID="desk-add-phone-deny"
              label="Deny"
              disabled={answering()}
              onPress={() => answer(code, () => pairing.denyPhone(deviceId))}
            />
            <SettingsButton
              testID="desk-add-phone-approve"
              variant="primary"
              label="Approve"
              disabled={answering()}
              onPress={() => answer(code, () => pairing.approvePhone(deviceId, code, expiresAtMs))}
            />
          </>
        );
      }
      case "expired":
      case "cancelled":
      case "denied":
      case "revoked":
        return main("Get a new code", "desk-add-phone-retry", pairing.createCode);
      case "failed":
      case "outcomeUnavailable":
      case "serviceUnavailable":
      case "hostUnavailable":
      case "updateRequired":
        return main("Try again", "desk-add-phone-retry", pairing.refresh);
      case "ready":
        return main("Show QR code", "desk-add-phone-create", pairing.createCode);
      case "added":
        return (
          <>
            <SettingsButton
              inset
              testID="desk-add-phone-add-another"
              label="Add another"
              accessibilityLabel="Add another phone"
              onPress={() => {
                wanted.set(true);
                pairing.refresh();
              }}
            />
            {main("Show devices", "desk-add-phone-devices", props.onDone)}
          </>
        );
      default:
        return null;
    }
  }

  return (
    <View
      testID="desk-settings-page-add-phone"
      class="min-h-[466px] flex-col items-center justify-center gap-1.5 pb-10"
    >
      {() => {
        const snapshot = current();
        const { title, detail } = phonePairingCopy(snapshot, signingIn());
        const buttons = actions(snapshot);
        return (
          <>
            {picture(snapshot)}
            <View role="status" class="flex-col items-center gap-1.5">
              <Text class="text-[15px] leading-[20px] font-semibold text-fg text-center">
                {title}
              </Text>
              {detail ? (
                <Text class="text-(--text-body) text-fg-subtle text-center">{detail}</Text>
              ) : null}
            </View>
            {snapshot.phase === "pending" ? (
              <Text
                testID="desk-add-phone-approval-code"
                class="mt-3 font-mono text-[40px] leading-[48px] font-semibold text-fg"
              >
                {snapshot.code}
              </Text>
            ) : null}
            {snapshot.phase === "waiting" ? (
              <>
                <Text
                  testID="desk-add-phone-expiry"
                  class="text-(--text-body) text-fg-subtle text-center"
                >
                  {() => `Expires in ${formatCountdown(snapshot.expiresAtMs, now())}`}
                </Text>
                <Text class="mt-3.5 text-(--text-label) text-fg-subtle text-center">
                  No Sigo on it yet? Get it from the App Store or Google Play first
                </Text>
              </>
            ) : null}
            {() =>
              problem().text && problem().step === step(snapshot) ? (
                <Text
                  testID="desk-add-phone-problem"
                  role="alert"
                  class="text-(--text-label) text-danger text-center"
                >
                  {problem().text}
                </Text>
              ) : null
            }
            {buttons ? <View class="mt-3.5 flex-row items-center gap-2.5">{buttons}</View> : null}
            {snapshot.phase === "pending" ? (
              <View class="mt-6">
                <ConnectSteps step={answering() ? "connect" : "approve"} />
              </View>
            ) : null}
          </>
        );
      }}
    </View>
  );
}

function picture(snapshot: PhonePairingSnapshot) {
  switch (snapshot.phase) {
    case "waiting":
      return (
        <View class="mb-2 rounded-(--radius-card) overflow-hidden border-[0.5px] border-line-hair">
          <QrMatrix modules={snapshot.modules} />
        </View>
      );
    case "added":
      return (
        <View testID="desk-add-phone-connected" class="mb-2">
          <Icon name="check" size="xl" tone="done" />
        </View>
      );
    default:
      return null;
  }
}

function main(label: string, testID: string, onPress: () => void) {
  return <SettingsButton testID={testID} variant="primary" label={label} onPress={onPress} />;
}
