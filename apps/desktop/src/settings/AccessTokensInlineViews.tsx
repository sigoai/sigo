import { type Accessor, Clipboard, Text, View } from "nsh";
import { Input } from "nsh/base";

import { Button, Icon, toast } from "../ui/index.ts";
import {
  type CreatedPersonalAccessTokenData,
  DAY_MS,
  EXPIRY_OPTIONS,
  formatShortDate,
  PAT_LIMIT,
  type PersonalAccessTokenSummaryData,
} from "./access-tokens-helpers.ts";

async function copyToClipboard(text: string, label: string) {
  try {
    await Clipboard.writeText(text);
    toast({ title: label, tone: "success" });
  } catch {
    toast({ title: "Could not copy. Select the text and copy it instead.", tone: "danger" });
  }
}

export interface CreateTokenInlinePanelProps {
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

export function CreateTokenInlinePanel(props: CreateTokenInlinePanelProps) {
  const previewDate = () => {
    const days = props.expiryDays();
    return days !== null ? formatShortDate(props.referenceNowMs() + days * DAY_MS) : undefined;
  };

  return (
    <View
      testID="desk-settings-tokens-create-panel"
      class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-4"
    >
      <Text class="text-(--text-body-lg) font-semibold text-fg select-none">
        Create Personal access token
      </Text>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-label) font-semibold text-fg select-none">Name</Text>
        <View class="px-2.5 py-1.5 rounded-(--radius-row) bg-fill-regular border border-line-hair">
          <Input
            testID="desk-settings-tokens-name-input"
            value={props.nameDraft()}
            placeholder="GitHub Actions deploy"
            maxLength={64}
            accessibilityLabel="Token name"
            onChange={(event) => props.onNameChange(event.value)}
          />
        </View>
        <Text class="text-(--text-caption) text-fg-subtle select-none">
          What will use this token? Up to 64 characters.
        </Text>
      </View>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-label) font-semibold text-fg select-none">Expiration</Text>
        <View
          role="radiogroup"
          accessibilityLabel="Token expiration"
          class="flex-row flex-wrap gap-2"
        >
          <Each of={EXPIRY_OPTIONS} key={(opt) => opt.label}>
            {(optAccessor) => {
              const opt = optAccessor();
              const checked = () => props.expiryDays() === opt.days;
              return (
                <Button
                  testID={`desk-settings-tokens-expiry-${opt.days ?? "none"}`}
                  variant={checked() ? "primary" : "secondary"}
                  size="sm"
                  label={opt.label}
                  accessibilityLabel={`Expires in ${opt.label}`}
                  onPress={() => props.onExpiryChange(opt.days)}
                />
              );
            }}
          </Each>
        </View>
        {() => {
          const date = previewDate();
          if (date) {
            return (
              <Text class="text-(--text-caption) text-fg-muted select-none">
                {`Expires on ${date}.`}
              </Text>
            );
          }
          return (
            <View
              testID="desk-settings-tokens-no-expiry-warning"
              role="status"
              class="px-3 py-2 rounded-(--radius-row) bg-fill-regular flex-row items-start gap-2"
            >
              <Icon name="alert-triangle" size="sm" tone="attention" />
              <Text class="flex-1 text-(--text-caption) text-fg-muted select-none">
                This token never expires. If it leaks, it keeps working until you revoke it. Choose
                an expiry unless a long-running server needs this token.
              </Text>
            </View>
          );
        }}
      </View>

      <View
        role="status"
        class="px-3 py-2 rounded-(--radius-row) bg-fill-regular flex-row items-start gap-2"
      >
        <Icon name="shield" size="sm" tone="muted" />
        <Text class="flex-1 text-(--text-caption) text-fg-muted select-none">
          Treat it like a password: it signs in as you. It can&apos;t manage tokens, sign-in
          methods, or your account, and never makes a device trusted.
        </Text>
      </View>

      {() =>
        props.limitReached() ? (
          <View
            testID="desk-settings-tokens-limit-alert"
            role="alert"
            class="px-3 py-2 rounded-(--radius-row) border border-danger flex-row items-start gap-2"
          >
            <Icon name="alert-circle" size="sm" tone="danger" />
            <Text class="flex-1 text-(--text-label) text-danger select-none">
              {`You already have ${PAT_LIMIT} active tokens, the most an account can have. Revoke one you no longer use, then try again.`}
            </Text>
          </View>
        ) : null
      }

      {() =>
        props.createError() ? (
          <Text role="alert" class="text-(--text-label) text-danger select-none">
            {props.createError()}
          </Text>
        ) : null
      }

      <View class="flex-row items-center justify-end gap-2 pt-2 border-t border-line-hair">
        <Button
          testID="desk-settings-tokens-create-cancel"
          variant="ghost"
          size="sm"
          label="Cancel"
          accessibilityLabel="Cancel creating token"
          onPress={props.onCancel}
        />
        <Button
          testID="desk-settings-tokens-create-submit"
          variant="primary"
          size="sm"
          label="Create token"
          disabled={props.pending()}
          accessibilityLabel="Create token"
          onPress={props.onSubmit}
        />
      </View>
    </View>
  );
}

export interface CreatedTokenInlinePanelProps {
  readonly token: CreatedPersonalAccessTokenData;
  readonly onDone: () => void;
}

export function CreatedTokenInlinePanel(props: CreatedTokenInlinePanelProps) {
  const created = props.token;
  const expiryCopy =
    created.expiresAt !== null ? `expires ${formatShortDate(created.expiresAt)}` : "no expiry";

  return (
    <View
      testID="desk-settings-tokens-created-panel"
      class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-4"
    >
      <View class="flex-col gap-1">
        <Text class="text-(--text-body-lg) font-semibold text-fg select-none">
          Copy your new token
        </Text>
        <Text class="text-(--text-label) text-fg-muted select-none">
          {`${created.name} · ${expiryCopy}. Store it in a secrets manager or your CI's secrets. You won't be able to see it again.`}
        </Text>
      </View>

      <View class="px-3 py-2.5 rounded-(--radius-row) bg-fill-regular border border-line-hair flex-row items-center justify-between gap-2">
        <Text
          testID="desk-settings-tokens-created-secret"
          accessibilityLabel="Personal access token"
          class="flex-1 text-(--text-label) font-mono text-fg"
        >
          {created.token}
        </Text>
        <Button
          testID="desk-settings-tokens-copy-secret"
          variant="secondary"
          size="sm"
          icon="copy"
          label="Copy"
          accessibilityLabel="Copy personal access token"
          onPress={() => void copyToClipboard(created.token, "Token copied.")}
        />
      </View>

      <View class="px-3 py-2 rounded-(--radius-row) bg-fill-regular flex-row items-center justify-between gap-2">
        <View class="flex-1 flex-col gap-0.5">
          <Text class="text-(--text-caption) text-fg-muted select-none">Link a computer</Text>
          <Text class="text-(--text-caption) font-mono text-fg">
            {`sigo computer link --token ${created.token}`}
          </Text>
        </View>
        <Button
          testID="desk-settings-tokens-copy-link-cmd"
          variant="ghost"
          size="sm"
          icon="copy"
          label="Copy"
          accessibilityLabel="Copy sigo computer link command"
          onPress={() =>
            void copyToClipboard(`sigo computer link --token ${created.token}`, "Command copied.")
          }
        />
      </View>

      <View class="flex-row justify-end pt-2 border-t border-line-hair">
        <Button
          testID="desk-settings-tokens-created-done"
          variant="primary"
          size="sm"
          label="Done"
          accessibilityLabel="Done viewing new token"
          onPress={props.onDone}
        />
      </View>
    </View>
  );
}

export interface RevokeTokenInlinePanelProps {
  readonly token: PersonalAccessTokenSummaryData;
  readonly pending: Accessor<boolean>;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export function RevokeTokenInlinePanel(props: RevokeTokenInlinePanelProps) {
  return (
    <View
      testID="desk-settings-tokens-revoke-panel"
      role="alertdialog"
      class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-4"
    >
      <View class="flex-col gap-1">
        <Text class="text-(--text-body-lg) font-semibold text-fg select-none">
          {`Revoke ${props.token.name}?`}
        </Text>
        <Text class="text-(--text-label) text-fg-muted select-none">
          Scripts and apps using this token stop working immediately. This can&apos;t be undone.
        </Text>
      </View>
      <View class="flex-row items-center justify-end gap-2 pt-2 border-t border-line-hair">
        <Button
          testID="desk-settings-tokens-revoke-cancel"
          variant="ghost"
          size="sm"
          label="Cancel"
          accessibilityLabel="Cancel revoking token"
          onPress={props.onCancel}
        />
        <Button
          testID="desk-settings-tokens-revoke-confirm"
          variant="danger"
          size="sm"
          label="Revoke token"
          disabled={props.pending()}
          accessibilityLabel={`Confirm revoke ${props.token.name}`}
          onPress={props.onConfirm}
        />
      </View>
    </View>
  );
}

export function AccessTokensEmptyView(props: { readonly onCreate: () => void }) {
  return (
    <View class="flex-col gap-5">
      <View
        testID="desk-settings-tokens-empty"
        class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
      >
        <View class="flex-col gap-1">
          <Text class="text-(--text-body) font-semibold text-fg select-none">
            No Personal access tokens yet
          </Text>
          <Text class="text-(--text-label) text-fg-muted select-none">
            Create one for each script, CI pipeline, or server, so you can revoke it on its own
            later.
          </Text>
        </View>
        <View class="flex-row">
          <Button
            testID="desk-settings-tokens-empty-create"
            variant="primary"
            size="sm"
            icon="plus"
            label="Create token"
            accessibilityLabel="Create personal access token"
            onPress={props.onCreate}
          />
        </View>
      </View>

      <View class="flex-col gap-2">
        <Text class="px-1 text-(--text-body) font-semibold text-fg select-none">
          How to use a token
        </Text>
        <View class="rounded-(--radius-card) bg-surface-card border border-line-hair flex-col">
          <View class="px-3 py-2.5 flex-col gap-0.5">
            <Text class="text-(--text-label) text-fg-muted select-none">
              Link a computer without a browser
            </Text>
            <Text class="text-(--text-caption) font-mono text-fg">
              {"sigo computer link --token <token>"}
            </Text>
          </View>
          <View class="border-t border-line-hair px-3 py-2.5 flex-col gap-0.5">
            <Text class="text-(--text-label) text-fg-muted select-none">
              Or set it in the environment for scripts and CI
            </Text>
            <Text class="text-(--text-caption) font-mono text-fg">
              {"SIGO_TOKEN=<token> sigo computer link"}
            </Text>
          </View>
          <View class="border-t border-line-hair px-3 py-2.5 flex-col gap-0.5">
            <Text class="text-(--text-label) text-fg-muted select-none">Call the Sigo API</Text>
            <Text class="text-(--text-caption) font-mono text-fg">
              {"Authorization: Bearer <token>"}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
