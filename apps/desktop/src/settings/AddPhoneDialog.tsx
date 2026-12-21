import { type Accessor, cleanup, effect, signal, Text, View } from "nsh";
import {
  type AccountSnapshot,
  type PhonePairingSnapshot,
  type PhonePairingTarget,
  SigoAddPhone,
} from "sigo-native";

import { Button, Dialog, Icon, IconButton, Scroll } from "../ui/index.ts";
import { QrMatrix } from "../ui/QrMatrix.tsx";
import { phonePairingMessage } from "./add-phone-message.ts";
import { PhoneApprovalPanel } from "./PhoneApprovalPanel.tsx";

interface PhonePairingActions {
  readonly snapshot: Accessor<PhonePairingSnapshot>;
  readonly refresh: () => void;
  readonly retryStatus: () => void;
  readonly createCode: () => void;
  readonly linkComputer: () => void;
  readonly approvePhone: (id: string, code: string, expires: number) => Promise<boolean>;
}

export interface AddPhoneContentProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly inline?: boolean;
  readonly onClose: () => void;
  readonly pairing?: PhonePairingActions;
}

// Subscribe once for the application so repeated openings reuse the same native watch.
let pairingSnapshot: Promise<Accessor<PhonePairingSnapshot>> | undefined;

function subscribeToPhonePairing() {
  pairingSnapshot ??= SigoAddPhone.snapshot().catch((error: unknown) => {
    pairingSnapshot = undefined;
    throw error;
  });
  return pairingSnapshot;
}

function createPhonePairingProjection(account?: Accessor<AccountSnapshot>): PhonePairingActions {
  const nativeSnapshot = signal<Accessor<PhonePairingSnapshot>>(() => ({ phase: "checking" }));
  const error = signal(false);
  let disposed = false;
  let opened = false;
  let lastScope = "";

  function dispatch(action: () => void) {
    error.set(false);
    try {
      action();
    } catch {
      error.set(true);
    }
  }

  cleanup(() => {
    disposed = true;
    if (opened) SigoAddPhone.close();
  });

  dispatch(() => {
    SigoAddPhone.open();
    opened = true;
    void subscribeToPhonePairing()
      .then((snapshot) => {
        if (!disposed) nativeSnapshot.set(snapshot);
      })
      .catch(() => {
        if (!disposed) error.set(true);
      });
  });

  effect(() => {
    const current = account?.();
    const scope = current
      ? JSON.stringify([current.phase, current.accountId, current.serviceOrigin])
      : "";
    if (scope !== lastScope && lastScope && opened) dispatch(() => SigoAddPhone.refresh());
    lastScope = scope;
  });

  return {
    snapshot: () => (error() ? { phase: "failed" } : nativeSnapshot()()),
    approvePhone: (id, code, expires) => SigoAddPhone.approvePhone(id, code, expires),
    createCode: () => dispatch(() => SigoAddPhone.createCode()),
    linkComputer: () => dispatch(() => SigoAddPhone.linkComputer()),
    refresh: () => dispatch(() => SigoAddPhone.refresh()),
    retryStatus: () => dispatch(() => SigoAddPhone.retryStatus()),
  };
}

function formatCountdown(expiresAt: number, now: number): string {
  const remaining = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
}

function TargetCard(props: { readonly target: PhonePairingTarget }) {
  return (
    <View
      testID="desk-add-phone-account-card"
      class="flex-col gap-2 rounded-(--radius-card) bg-fill-regular px-3.5 py-2.5"
    >
      {[
        ["Account", props.target.account],
        ["Service", props.target.service],
        ["Computer", props.target.computer],
      ].map(([label, value]) => (
        <View class="flex-row flex-wrap gap-2">
          <Text class="text-(--text-label) text-fg-subtle select-none">{label}</Text>
          <Text class="text-(--text-body) text-fg select-none">{value}</Text>
        </View>
      ))}
    </View>
  );
}

function primaryAction(label: string, id: string, onPress: () => void) {
  return <Button testID={id} variant="primary" size="md" label={label} onPress={onPress} />;
}

/** The same Add phone content is presented in the workbench dialog and inline in Settings. */
export function AddPhoneContent(props: AddPhoneContentProps) {
  const pairing = props.pairing ?? createPhonePairingProjection(props.account);
  const compact = signal(false);
  const now = signal(0);
  const signInError = signal(false);
  const approving = signal(false);
  const approvalFailure = signal("");
  const pastDeadline = signal(false);
  effect(() => {
    const snapshot = pairing.snapshot();
    if (snapshot.phase !== "waiting") return;
    const tick = () => {
      const instant = Date.now();
      now.set(instant);
      pastDeadline.set(instant >= snapshot.expiresAtMs);
    };
    const initial = setTimeout(tick, 0);
    const ticker = setInterval(tick, 250);
    cleanup(() => {
      clearTimeout(initial);
      clearInterval(ticker);
    });
  });

  const presentation = (): PhonePairingSnapshot => {
    const snapshot = pairing.snapshot();
    return snapshot.phase === "waiting" && pastDeadline() ? { phase: "checking" } : snapshot;
  };

  function signIn() {
    signInError.set(false);
    const signingIn = props.account?.().phase === "signingIn";
    void SigoAddPhone.signIn(signingIn).catch(() => {
      signInError.set(true);
    });
  }

  const actions = () => {
    const snapshot = presentation();
    switch (snapshot.phase) {
      case "signedOut":
      case "sessionExpired":
      case "accountMismatch":
        return primaryAction(
          props.account?.().phase === "signingIn"
            ? "Open browser again"
            : presentation().phase === "signedOut"
              ? "Sign in"
              : "Sign in again",
          "desk-add-phone-sign-in",
          signIn,
        );
      case "linkRequired":
        return (
          <>
            <Button variant="secondary" size="md" label="Check again" onPress={pairing.refresh} />
            {primaryAction("Link this Computer", "desk-add-phone-link", pairing.linkComputer)}
          </>
        );
      case "reconnecting":
        return snapshot.retryAvailable
          ? primaryAction("Try again", "desk-add-phone-retry-status", pairing.retryStatus)
          : null;
      case "pending":
        return (
          <Button
            testID="desk-add-phone-approve"
            variant="primary"
            size="md"
            label="Approve phone"
            disabled={approving()}
            onPress={() => {
              if (approving()) return;
              approving.set(true);
              approvalFailure.set("");
              const failed = () => approvalFailure.set(snapshot.code);
              void pairing
                .approvePhone(snapshot.deviceId, snapshot.code, snapshot.expiresAtMs)
                .then((approved) => {
                  if (!approved) failed();
                }, failed)
                .finally(() => approving.set(false));
            }}
          />
        );
      case "expired":
      case "cancelled":
      case "denied":
      case "revoked":
        return primaryAction("Get a new code", "desk-add-phone-retry", pairing.createCode);
      case "failed":
      case "outcomeUnavailable":
      case "serviceUnavailable":
      case "hostUnavailable":
      case "updateRequired":
        return primaryAction("Try again", "desk-add-phone-retry", pairing.refresh);
      case "ready":
        return primaryAction("Create QR code", "desk-add-phone-create", pairing.createCode);
      case "added":
        return (
          <>
            <Button
              testID="desk-add-phone-add-another"
              variant="secondary"
              size="md"
              label="Add another"
              accessibilityLabel="Add another phone"
              onPress={pairing.refresh}
            />
            {primaryAction("Done", "desk-add-phone-done", props.onClose)}
          </>
        );
      default:
        return null;
    }
  };

  const body = () => {
    const snapshot = presentation();
    const message = phonePairingMessage(snapshot, props.account?.().phase === "signingIn");
    const signInAvailable =
      snapshot.phase === "signedOut" ||
      snapshot.phase === "sessionExpired" ||
      snapshot.phase === "accountMismatch";
    return (
      <View
        class={
          compact() ? "flex-col gap-7 px-6 pt-[18px] pb-6" : "flex-row gap-7 px-6 pt-[18px] pb-6"
        }
      >
        {snapshot.phase === "waiting" ? (
          <View
            class={`w-[212px] shrink-0 flex-col items-center gap-2.5 ${compact() ? "self-center" : ""}`}
          >
            <QrMatrix modules={snapshot.modules} />
            <Text
              testID="desk-add-phone-expiry"
              class="text-(--text-label) text-fg-subtle select-none"
            >
              {() =>
                now() > 0
                  ? `Expires in ${formatCountdown(snapshot.expiresAtMs, now())}, single use`
                  : "Single use"
              }
            </Text>
          </View>
        ) : null}
        {snapshot.phase === "pending" ? (
          <PhoneApprovalPanel request={snapshot} compact={compact()} />
        ) : null}
        {snapshot.phase === "added" ? (
          <View
            testID="desk-add-phone-connected"
            class={`w-[212px] h-[212px] shrink-0 rounded-(--radius-card) bg-fill-regular flex-col items-center justify-center gap-3 px-3 ${compact() ? "self-center" : ""}`}
          >
            <Icon name="check-circle-2" size="lg" tone="done" />
            <Text class="text-(--text-body-lg) font-semibold text-fg select-none">Phone added</Text>
            {snapshot.deviceName ? (
              <Text class="text-(--text-body) text-fg-muted select-none">
                {snapshot.deviceName}
              </Text>
            ) : null}
          </View>
        ) : null}
        <View class={`min-w-0 flex-col gap-[18px] ${compact() ? "" : "flex-1"}`}>
          {message ? (
            <Text role="status" class="text-(--text-body) text-fg-muted select-none">
              {message}
            </Text>
          ) : null}
          {snapshot.phase === "pending" && approvalFailure() === snapshot.code ? (
            <Text role="status" class="text-(--text-body) text-fg-muted select-none">
              Could not approve this request. Try again or check Inbox for the latest request.
            </Text>
          ) : null}
          {signInAvailable && signInError() ? (
            <Text role="status" class="text-(--text-body) text-fg-muted select-none">
              Could not open the sign-in page. Open your browser and try again.
            </Text>
          ) : null}
          {"target" in snapshot ? <TargetCard target={snapshot.target} /> : null}
          {snapshot.phase === "waiting" ? (
            <View class="flex-row items-center gap-2">
              <Icon name="loader-2" size="sm" tone="muted" />
              <Text
                role="status"
                testID="desk-add-phone-waiting"
                class="text-(--text-body) text-fg-muted select-none"
              >
                Waiting for phone scan...
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  const retryButton = () => (
    <Button
      testID="desk-add-phone-retry"
      variant="secondary"
      size="sm"
      label="Try again"
      accessibilityLabel="Try generating pairing code again"
      onPress={() => void startPairing()}
    />
  );

  const pinActions = () => !props.inline && (phase() === "connected" || phase() === "error");

  const actions = () =>
    phase() === "error" && !props.inline ? (
      <View class="flex-row justify-end">{retryButton()}</View>
    ) : phase() === "connected" ? (
      <View class="mt-auto flex-row justify-end gap-2">
        <Button
          testID="desk-add-phone-add-another"
          variant="secondary"
          size="md"
          label="Add another"
          accessibilityLabel="Add another phone"
          onPress={() => void startPairing()}
        />
        <Button
          testID="desk-add-phone-done"
          variant="primary"
          size="md"
          label="Done"
          accessibilityLabel="Done adding phone"
          onPress={() => props.onClose()}
        />
      </View>
    ) : (
      <View class="flex-row items-center gap-2">
        <Icon name="loader-2" size="sm" tone="muted" />
        <Text testID="desk-add-phone-waiting" class="text-(--text-body) text-fg-muted select-none">
          Waiting for phone scan...
        </Text>
      </View>
    );

  const body = () => (
    <View
      class={
        compact() ? "flex-col gap-7 px-6 pt-[18px] pb-6" : "flex-row gap-7 px-6 pt-[18px] pb-6"
      }
    >
      <View
        class={`w-[212px] shrink-0 flex-col items-center gap-2.5 ${compact() ? "self-center" : ""}`}
      >
        {() => {
          const current = phase();
          if (current === "connected") {
            return (
              <View
                testID="desk-add-phone-connected"
                class="w-[212px] h-[212px] rounded-(--radius-card) bg-fill-regular flex-col items-center justify-center gap-3 px-3"
              >
                <Icon name="check-circle-2" size="lg" tone="done" />
                <Text class="text-(--text-body-lg) font-semibold text-fg select-none">
                  {`${connectedName} connected`}
                </Text>
              </View>
            );
          }
          if (current === "error") {
            return (
              <View
                testID="desk-add-phone-error"
                class="w-[212px] h-[212px] rounded-(--radius-card) bg-fill-regular flex-col items-center justify-center gap-3 p-4"
              >
                <Icon name="alert-circle" size="lg" tone="attention" />
                <Text class="text-(--text-label) text-fg-muted select-none">{errorMessage()}</Text>
                {props.inline ? retryButton() : null}
              </View>
            );
          }
          return (
            <View class="flex-col items-center gap-2.5">
              <QrMatrix value={token() || "sigo-add-phone-pending"} />
              <Text
                testID="desk-add-phone-expiry"
                class="text-(--text-label) text-fg-subtle select-none"
              >
                {current === "loading"
                  ? "Generating code..."
                  : `Refreshes in ${expiresAt() > 0 ? formatCountdown(expiresAt()) : "4:52"} · single use`}
              </Text>
            </View>
          );
        }}
      </View>

      <View class={`min-w-0 flex-col gap-[18px] ${compact() ? "" : "flex-1"}`}>
        <View class="flex-col gap-3.5">
          <View class="flex-row gap-3">
            <View class="w-[22px] h-[22px] shrink-0 rounded-(--radius-capsule) bg-fill-regular items-center justify-center">
              <Text class="text-(--text-label) font-semibold text-fg select-none">1</Text>
            </View>
            <View class="flex-1 flex-col gap-0.5">
              <Text class="text-(--text-body) font-semibold text-fg select-none">
                Scan with your phone camera
              </Text>
              <Text class="text-(--text-body) text-fg-muted select-none">
                If Sigo is not installed, the App Store or Google Play opens first; setup continues
                automatically after install.
              </Text>
            </View>
          </View>

          <View class="flex-row gap-3">
            <View class="w-[22px] h-[22px] shrink-0 rounded-(--radius-capsule) bg-fill-regular items-center justify-center">
              <Text class="text-(--text-label) font-semibold text-fg select-none">2</Text>
            </View>
            <View class="flex-1 flex-col gap-0.5">
              <Text class="text-(--text-body) font-semibold text-fg select-none">
                Phone signs in to your account automatically
              </Text>
              <Text class="text-(--text-body) text-fg-muted select-none">
                No password needed on the phone. This computer and your other computers on the
                account will appear.
              </Text>
            </View>
          </View>
        </View>

        <View
          testID="desk-add-phone-account-card"
          class="flex-row items-center gap-2.5 px-3.5 py-2.5 rounded-(--radius-card) bg-fill-regular"
        >
          <View class="w-6 h-6 shrink-0 rounded-(--radius-capsule) bg-fill-strong items-center justify-center">
            <Text class="text-(--text-caption) font-semibold text-fg select-none">
              {() => accountInitial(accountName())}
            </Text>
          </View>
          <View class="flex-1 flex-col">
            <Text class="text-(--text-body) font-medium text-fg select-none">{accountName}</Text>
            <Text class="text-(--text-label) text-fg-subtle select-none">{providerLabel}</Text>
          </View>
        </View>

        {() => (pinActions() ? null : actions())}
      </View>
    </View>
  );

  return (
    <View
      testID={props.inline ? "desk-add-phone-inline" : "desk-add-phone-content"}
      class="min-h-0 shrink flex-col bg-surface-card"
      onLayout={({ bounds }) => compact.set(bounds.size.width < 600)}
    >
      <View class="shrink-0 flex-row items-center gap-3 pt-[18px] pr-4 pb-0 pl-6">
        {props.inline ? (
          <Button
            testID="desk-add-phone-back"
            variant="ghost"
            size="sm"
            icon="chevron-left"
            label="Account and devices"
            accessibilityLabel="Back to Account and devices"
            onPress={props.onClose}
          />
        ) : (
          <>
            <Text
              testID="desk-add-phone-title"
              role="header"
              class="flex-1 text-(--text-title) font-semibold text-fg select-none"
            >
              Add phone
            </Text>
            <IconButton
              testID="desk-add-phone-close"
              icon="x"
              size="sm"
              variant="ghost"
              accessibilityLabel="Close Add phone"
              onPress={props.onClose}
            />
          </>
        )}
      </View>

      {props.inline ? (
        body()
      ) : (
        <Scroll testID="desk-add-phone-body" class="min-h-0 shrink">
          {body}
        </Scroll>
      )}
      <View class="shrink-0 flex-row flex-wrap justify-end gap-2 px-6 pb-4">{actions}</View>
    </View>
  );
}

export interface AddPhoneDialogProps extends Omit<AddPhoneContentProps, "inline" | "onClose"> {
  readonly open: Accessor<boolean>;
  readonly onOpenChange: (open: boolean) => void;
}

export function AddPhoneDialog(props: AddPhoneDialogProps) {
  return (
    <Dialog
      open={props.open()}
      onOpenChange={(event) => props.onOpenChange(event.open)}
      size="add-phone"
      animation="fade"
      closeOnEscape
      accessibilityLabel="Add phone"
      testID="desk-add-phone-dialog"
      class="bg-surface-card"
    >
      {() =>
        props.open() ? (
          <AddPhoneContent
            {...(props.account ? { account: props.account } : {})}
            {...(props.pairing ? { pairing: props.pairing } : {})}
            onClose={() => props.onOpenChange(false)}
          />
        ) : null
      }
    </Dialog>
  );
}
