import { type Accessor, Clipboard, Text, View } from "nsh";

import {
  Dialog,
  SettingsButton,
  SettingsDialogBody,
  SettingsField,
  SettingsInput,
  SettingsMenuButton,
  SettingsRow,
  toast,
} from "../ui/index.ts";
import {
  type CreatedPersonalAccessTokenData,
  DAY_MS,
  EXPIRY_OPTIONS,
  formatShortDate,
  PAT_LIMIT,
  type PersonalAccessTokenSummaryData,
} from "./access-tokens-helpers.ts";

async function copyToClipboard(text: string, done: string) {
  try {
    await Clipboard.writeText(text);
    toast({ title: done, tone: "success" });
  } catch {
    toast({ title: "Couldn't copy it. Try again", tone: "danger" });
  }
}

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
      size="confirm"
      closeOnEscape
      accessibilityLabel="Create token"
      testID="desk-settings-tokens-create-panel"
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
    >
      <SettingsDialogBody
        title="Create token"
        actions={
          <>
            <SettingsButton
              inset
              testID="desk-settings-tokens-create-cancel"
              label="Cancel"
              onPress={() => props.onCancel()}
            />
            <SettingsButton
              testID="desk-settings-tokens-create-submit"
              variant="primary"
              label={props.pending() ? "Creating…" : "Create"}
              disabled={props.pending()}
              onPress={() => props.onSubmit()}
            />
          </>
        }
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
      </SettingsDialogBody>
    </Dialog>
  );
}

/** The only time the token is shown, so only Done closes it. */
export function CreatedTokenDialog(props: {
  readonly token: CreatedPersonalAccessTokenData;
  readonly onDone: () => void;
}) {
  const secret = props.token.token;
  return (
    <Dialog
      open
      size="wide"
      closeOnEscape={false}
      closeOnBackdropPress={false}
      accessibilityLabel="Copy your token now"
      testID="desk-settings-tokens-created-panel"
    >
      <SettingsDialogBody
        title="Copy your token now"
        description="You won't be able to see it again."
        actions={
          <SettingsButton
            testID="desk-settings-tokens-created-done"
            variant="primary"
            label="Done"
            onPress={() => props.onDone()}
          />
        }
      >
        <View class="min-h-8 flex-row items-center gap-2 pl-2.5 pr-[3px] rounded-(--radius-row) bg-fill-faint">
          <Text
            testID="desk-settings-tokens-created-secret"
            accessibilityLabel="Personal access token"
            class="flex-1 min-w-0 truncate font-mono text-(--text-label) text-fg"
          >
            {secret}
          </Text>
          <SettingsButton
            inset
            testID="desk-settings-tokens-copy-secret"
            variant="fix"
            label="Copy"
            accessibilityLabel="Copy token"
            onPress={() => void copyToClipboard(secret, "Token copied")}
          />
        </View>
        <View class="flex-col">
          <UseRow
            title="Link a computer"
            shown="sigo computer link --token …"
            action="Copy command"
            testID="desk-settings-tokens-copy-link-cmd"
            onCopy={() =>
              void copyToClipboard(`sigo computer link --token ${secret}`, "Command copied")
            }
          />
          <UseRow
            title="Scripts and CI"
            shown="SIGO_TOKEN=…"
            action="Copy line"
            testID="desk-settings-tokens-copy-env"
            onCopy={() => void copyToClipboard(`SIGO_TOKEN=${secret}`, "Line copied")}
          />
        </View>
      </SettingsDialogBody>
    </Dialog>
  );
}

function UseRow(props: {
  readonly title: string;
  readonly shown: string;
  readonly action: string;
  readonly testID: string;
  readonly onCopy: () => void;
}) {
  return (
    <SettingsRow
      title={props.title}
      detail={<Text class="font-mono text-(--text-label) text-fg-subtle">{props.shown}</Text>}
    >
      <SettingsButton testID={props.testID} label={props.action} onPress={() => props.onCopy()} />
    </SettingsRow>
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
      size="confirm"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={title}
      testID="desk-settings-tokens-revoke-panel"
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
    >
      <SettingsDialogBody
        title={title}
        description="Scripts and apps using this token stop working immediately. This can't be undone."
        actions={
          <>
            <SettingsButton
              inset
              testID="desk-settings-tokens-revoke-cancel"
              label="Cancel"
              onPress={() => props.onCancel()}
            />
            <SettingsButton
              testID="desk-settings-tokens-revoke-confirm"
              variant="danger"
              label="Revoke token"
              disabled={props.pending()}
              onPress={() => props.onConfirm()}
            />
          </>
        }
      />
    </Dialog>
  );
}
