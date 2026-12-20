import { type Accessor, cleanup, effect, signal, Text, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import { parseJsonRecord } from "../platform/json-record.ts";
import { Button, Dialog, Icon, IconButton, Scroll } from "../ui/index.ts";
import { QrMatrix } from "../ui/QrMatrix.tsx";

export type AddPhonePhase = "idle" | "loading" | "waiting" | "connected" | "error";

export interface AddPhoneContentProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly initialPhase?: AddPhonePhase;
  readonly connectedDeviceName?: string;
  readonly inline?: boolean;
  readonly onClose: () => void;
  /** Optional test override to bypass live `SigoAccount` RPCs in deterministic fixtures. */
  readonly issueLogin?: () => Promise<{ readonly token: string; readonly expiresAt: number }>;
  readonly cancelLogin?: (token: string) => Promise<void>;
}

function parseIssuedLogin(
  raw: string,
): { readonly token: string; readonly expiresAt: number } | null {
  try {
    const parsed = parseJsonRecord(raw);
    const token = parsed["token"];
    if (typeof token === "string" && token.length > 0) {
      const rawExpiresAt = parsed["expiresAt"];
      const expiresAt = typeof rawExpiresAt === "number" ? rawExpiresAt : Date.now() + 300_000;
      return { token, expiresAt };
    }
  } catch {
    // Malformed JSON handled as an error state by caller.
  }
  return null;
}

function accountInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : "S";
}

function formatCountdown(expiresAt: number): string {
  const remainingSec = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

/**
 * Reusable Add phone pairing content (`DeskAddPhone.dc.html`, `DP-039`, Decision 0158).
 *
 * Rendered inside `AddPhoneDialog` when opened from the sidebar footer, or expanded inline in
 * the Settings right column when opened from `Account and devices` (never stacking a second modal).
 */
export function AddPhoneContent(props: AddPhoneContentProps) {
  const phase = signal<AddPhonePhase>(props.initialPhase ?? "idle");
  const token = signal("");
  const expiresAt = signal(0);
  const errorMessage = signal("");
  const connectedName = props.connectedDeviceName ?? "Phone";
  const compact = signal(false);

  function cancelLogin(token: string) {
    const cancel =
      props.cancelLogin ?? ((value: string) => SigoAccount.cancelAddDeviceLogin(value));
    void cancel(token).catch(() => {
      // The code expires on the service if cancellation cannot reach it.
    });
  }

  let dismissed = false;
  cleanup(() => {
    dismissed = true;
    const activeToken = token();
    if (activeToken && phase() === "waiting") cancelLogin(activeToken);
  });

  async function startPairing() {
    phase.set("loading");
    errorMessage.set("");
    try {
      const issued = props.issueLogin
        ? await props.issueLogin()
        : parseIssuedLogin(await SigoAccount.issueAddDeviceLogin());
      if (dismissed) {
        if (issued) cancelLogin(issued.token);
        return;
      }
      if (!issued) {
        phase.set("error");
        errorMessage.set("Could not create a pairing code. Try again.");
        return;
      }
      token.set(issued.token);
      expiresAt.set(issued.expiresAt);
      phase.set("waiting");
    } catch (err) {
      if (dismissed) return;
      phase.set("error");
      errorMessage.set(
        err instanceof Error ? err.message : "Could not create a pairing code. Try again.",
      );
    }
  }

  // Automatically issue a single-use pairing code when opened in interactive mode.
  let initialized = false;
  effect(() => {
    if (initialized) return;
    initialized = true;
    if (props.initialPhase === undefined) {
      void startPairing();
    }
  });

  const providerLabel = () => {
    const snap = props.account?.();
    if (!snap) return "GitHub account · official server";
    const provider = snap.provider ? `${snap.provider} account` : "Sigo account";
    const server = snap.official ? "official server" : snap.serverHost || "self-hosted server";
    return `${provider} · ${server}`;
  };

  const accountName = () => props.account?.().accountName || "alex-chen";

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
      onLayout={({ bounds }) => {
        if (!props.inline) compact.set(bounds.size.width < 600);
      }}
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
          <Text
            testID="desk-add-phone-title"
            role="header"
            class="flex-1 text-(--text-title) font-semibold text-fg select-none"
          >
            Add phone
          </Text>
        )}
        {props.inline ? null : (
          <IconButton
            testID="desk-add-phone-close"
            icon="x"
            size="sm"
            variant="ghost"
            accessibilityLabel="Close Add phone"
            onPress={props.onClose}
          />
        )}
      </View>

      {props.inline ? (
        body()
      ) : (
        <>
          <Scroll testID="desk-add-phone-body" class="min-h-0 shrink">
            {body()}
          </Scroll>
          {() => (pinActions() ? <View class="shrink-0 px-6 pb-4">{actions()}</View> : null)}
        </>
      )}

      <View class="shrink-0 px-6 pt-3 pb-4 border-t border-line-hair">
        <Text class="text-(--text-label) text-fg-subtle select-none">
          Can&apos;t scan? Open Sigo on your phone and sign in with the same account.
        </Text>
      </View>
    </View>
  );
}

export interface AddPhoneDialogProps {
  readonly open: Accessor<boolean>;
  readonly onOpenChange: (open: boolean) => void;
  readonly account?: Accessor<AccountSnapshot>;
  readonly initialPhase?: AddPhonePhase;
  readonly connectedDeviceName?: string;
  readonly issueLogin?: () => Promise<{ readonly token: string; readonly expiresAt: number }>;
  readonly cancelLogin?: (token: string) => Promise<void>;
}

/**
 * Standalone native `Dialog` for `DeskAddPhone.dc.html`, opened from the sidebar footer.
 */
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
            {...(props.initialPhase ? { initialPhase: props.initialPhase } : {})}
            {...(props.connectedDeviceName
              ? { connectedDeviceName: props.connectedDeviceName }
              : {})}
            {...(props.issueLogin ? { issueLogin: props.issueLogin } : {})}
            {...(props.cancelLogin ? { cancelLogin: props.cancelLogin } : {})}
            onClose={() => props.onOpenChange(false)}
          />
        ) : null
      }
    </Dialog>
  );
}
