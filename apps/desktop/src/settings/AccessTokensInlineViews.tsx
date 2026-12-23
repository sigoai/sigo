import { type Accessor, Clipboard, signal, Text, View } from "nsh";

import {
  Dialog,
  DialogBody,
  SettingsField,
  SettingsInput,
  SettingsMenuButton,
  SettingsRow,
} from "../ui/index.ts";
import {
  type CreatedPersonalAccessTokenData,
  DAY_MS,
  EXPIRY_OPTIONS,
  formatShortDate,
  PAT_LIMIT,
  type PersonalAccessTokenSummaryData,
} from "./access-tokens-helpers.ts";

export interface CreateTokenDialogProps {
  readonly nameDraft: Accessor<string>;
  readonly onNameChange: (value: string) => void;
  readonly expiryDays: Accessor<number | null>;
  readonly onExpiryChange: (days: number | null) => void;
  readonly referenceNowMs: Accessor<number>;
  readonly limitReached: Accessor<boolean>;
  readonly createError: Accessor<string>;
  readonly pending: Accessor<boolean>;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}

export function CreateTokenDialog(props: CreateTokenDialogProps) {
  const expiryLabel = () =>
    EXPIRY_OPTIONS.find(({ days }) => days === props.expiryDays())?.label ?? "";
  const expiryDate = () => {
    const days = props.expiryDays();
    return days === null ? undefined : formatShortDate(props.referenceNowMs() + days * DAY_MS);
  };

  return (
    <Dialog
      open
      size="question"
      closeOnEscape
      accessibilityLabel="Create token"
      testID="desk-settings-tokens-create-panel"
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
    >
      <DialogBody
        title="Create token"
        cancel={{ testID: "desk-settings-tokens-create-cancel", onPress: () => props.onCancel() }}
        action={{
          testID: "desk-settings-tokens-create-submit",
          label: "Create token",
          busy: props.pending() ? "Creating…" : undefined,
          onPress: () => props.onSubmit(),
        }}
      >
        <SettingsField tight label="What will use it" error={props.createError() || undefined}>
          <SettingsInput
            testID="desk-settings-tokens-name-input"
            autoFocus
            value={props.nameDraft()}
            placeholder="GitHub Actions deploy"
            maxLength={64}
            accessibilityLabel="What will use it"
            onChange={({ value }) => props.onNameChange(value)}
          />
        </SettingsField>
        <SettingsRow title="Expires" value={expiryDate()}>
          <SettingsMenuButton
            testID="desk-settings-tokens-expiry"
            menuId="desk-settings-tokens-expiry"
            label={expiryLabel()}
            accessibilityLabel={`Expires, ${expiryLabel()}`}
            items={() =>
              EXPIRY_OPTIONS.map(({ label, days }) => ({
                id: days === null ? "never" : String(days),
                label,
                checked: props.expiryDays() === days,
                onSelect: () => props.onExpiryChange(days),
              }))
            }
          />
        </SettingsRow>
        {() => {
          const never = props.expiryDays() === null;
          return (
            <Text
              class="text-(--text-label) leading-[16px] text-fg-subtle"
              {...(never && {
                testID: "desk-settings-tokens-no-expiry-warning",
                role: "status" as const,
              })}
            >
              {never ? (
                <Text class="text-status-attention">
                  {"If it leaks, it works until you revoke it. "}
                </Text>
              ) : null}
              It signs in as you, so treat it like a password. It can&apos;t manage tokens or your
              account
            </Text>
          );
        }}
        {() =>
          props.limitReached() ? (
            <Text
              testID="desk-settings-tokens-limit-alert"
              role="alert"
              class="text-(--text-label) text-danger"
            >
              {`You have ${PAT_LIMIT} tokens, the most an account can have. Revoke one first`}
            </Text>
          ) : null
        }
      </DialogBody>
    </Dialog>
  );
}

/** The only time the token is shown: one press takes it and goes on, and Escape does nothing. */
export function CreatedTokenDialog(props: {
  readonly token: CreatedPersonalAccessTokenData;
  readonly onDone: () => void;
}) {
  const failed = signal(false);
  const copyAndClose = () => {
    void Clipboard.writeText(props.token.token).then(props.onDone, () => failed.set(true));
  };
  return (
    <Dialog
      open
      size="form"
      closeOnEscape={false}
      closeOnBackdropPress={false}
      accessibilityLabel="Copy your token now"
      testID="desk-settings-tokens-created-panel"
    >
      <DialogBody
        title="Copy your token now"
        description="Sigo shows it only this once."
        problem={failed() ? "Could not copy it. Try again." : undefined}
        {...(failed() && { other: { label: "Close", onPress: () => props.onDone() } })}
        action={{
          testID: "desk-settings-tokens-created-copy",
          label: "Copy and close",
          onPress: copyAndClose,
        }}
      >
        <View class="flex-col gap-1.5">
          <View class="min-h-9 flex-row items-center px-3 rounded-(--radius-row) corner-squircle bg-fill-faint border border-line-well">
            <Text
              testID="desk-settings-tokens-created-secret"
              accessibilityLabel="Personal access token"
              class="flex-1 min-w-0 font-mono text-(--text-label) leading-[16px] text-fg"
            >
              {props.token.token}
            </Text>
          </View>
          <Text class="text-(--text-label) leading-[16px] text-fg-subtle">
            A script finds it when you put it in SIGO_TOKEN.
          </Text>
        </View>
      </DialogBody>
    </Dialog>
  );
}

export function RevokeTokenDialog(props: {
  readonly token: PersonalAccessTokenSummaryData;
  readonly pending: Accessor<boolean>;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const title = `Revoke ${props.token.name}?`;
  return (
    <Dialog
      open
      size="question"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={title}
      testID="desk-settings-tokens-revoke-panel"
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
    >
      <DialogBody
        title={title}
        description="Scripts and apps using this token stop working immediately. This can't be undone."
        cancel={{ testID: "desk-settings-tokens-revoke-cancel", onPress: () => props.onCancel() }}
        action={{
          testID: "desk-settings-tokens-revoke-confirm",
          tone: "danger",
          label: "Revoke token",
          busy: props.pending() ? "Revoking…" : undefined,
          onPress: () => props.onConfirm(),
        }}
      />
    </Dialog>
  );
}
