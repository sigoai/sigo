import { type Accessor, Clipboard, Text, untracked, View } from "nsh";

import { IconButton, openLink, SettingsButton, SettingsField, SettingsInput } from "../ui/index.ts";
import {
  type AddProviderErrorCode,
  type AddProviderStep,
  formatErrorCopy,
  type ModelCredentialSummaryData,
  type ProviderMeta,
} from "./models-types.ts";

export interface AddProviderKeyFormProps {
  readonly step: AddProviderStep;
  readonly meta: ProviderMeta;
  readonly computerName: string;
  /** The saved key this one takes over from. */
  readonly replacing?: ModelCredentialSummaryData;
  readonly apiKeyDraft: Accessor<string>;
  readonly onApiKeyChange: (value: string) => void;
  /** The key belongs to another provider. */
  readonly mismatch: Accessor<ProviderMeta | undefined>;
  readonly onSwitchProvider: (providerId: string) => void;
  readonly errorCode: AddProviderErrorCode;
  readonly onSubmit: () => void;
}

const TONES = { attention: "text-status-attention", danger: "text-danger" } as const;

/** One field. What Sigo checks, and where the key stays, is one quiet line under it. */
export function AddProviderKeyForm(props: AddProviderKeyFormProps) {
  const { replacing } = props;
  const verifying = props.step === "verifying";
  const failure =
    props.step === "failed"
      ? formatErrorCopy(props.errorCode, props.meta, props.computerName)
      : undefined;
  const label = replacing ? "New key" : "API key";
  const empty = () => props.apiKeyDraft().trim() === "";
  // What went wrong is about the key that was tried, so it goes away once the key changes.
  const triedKey = untracked(props.apiKeyDraft);
  const failed = () => (props.apiKeyDraft() === triedKey ? failure : undefined);
  const rejected = () => failed() !== undefined && props.errorCode === "invalidKey";

  function message(): { trouble?: string; tone?: keyof typeof TONES; help?: string } {
    const other = props.mismatch();
    if (other) {
      const article = /^[AEIOU]/.test(other.name) ? "an" : "a";
      return { trouble: `This looks like ${article} ${other.name} key`, tone: "attention" };
    }
    const problem = failed();
    if (problem) return { trouble: problem.title, tone: problem.tone, help: problem.help };
    if (verifying)
      return { help: `${props.computerName} is trying the key with a one-word question` };
    if (replacing) {
      const current = replacing.keyLast4 ? `••••${replacing.keyLast4}` : "The current key";
      return { help: `${current} keeps working until the new key passes` };
    }
    return { help: `Stays encrypted on ${props.computerName}. Sigo's servers never see it` };
  }

  return (
    <View class="flex-col gap-[26px]">
      <SettingsField label={label}>
        <SettingsInput
          testID="desk-add-provider-api-key-input"
          mono={!empty()}
          masked
          autoFocus
          value={props.apiKeyDraft()}
          disabled={verifying}
          autoCorrect={false}
          autoCapitalize="none"
          placeholder="Paste your key"
          accessibilityLabel={label}
          onChange={({ value }) => props.onApiKeyChange(value)}
          end={
            verifying ? null : empty() ? (
              <SettingsButton
                inset
                testID="desk-add-provider-paste"
                label="Paste"
                onPress={() =>
                  void Clipboard.readText().then((text) => props.onApiKeyChange(text.trim()))
                }
              />
            ) : (
              <IconButton
                testID="desk-add-provider-clear-key"
                icon="x"
                size="sm"
                accessibilityLabel="Clear key"
                onPress={() => props.onApiKeyChange("")}
              />
            )
          }
        />
        <View testID="desk-add-provider-message" role="status" class="flex-col">
          {() => {
            const { trouble, tone, help } = message();
            return (
              <Text class="text-(--text-label) leading-[16px] text-fg-subtle">
                {trouble ? <Text class={TONES[tone ?? "attention"]}>{`${trouble}. `}</Text> : null}
                {help}
              </Text>
            );
          }}
        </View>
      </SettingsField>

      <View class="flex-row items-center justify-end gap-2.5">
        {() => {
          const other = props.mismatch();
          if (other) {
            return (
              <SettingsButton
                inset
                testID="desk-add-provider-switch-provider"
                variant="fix"
                label={`Connect ${other.name}`}
                onPress={() => props.onSwitchProvider(other.id)}
              />
            );
          }
          if (!props.meta.consoleUrl) return null;
          const action = failed()?.action;
          if (action) {
            return (
              <SettingsButton
                inset
                variant="fix"
                label={action}
                onPress={() => void openLink(props.meta.consoleUrl)}
              />
            );
          }
          return !replacing && empty() ? (
            <SettingsButton
              inset
              external
              label="Get a key"
              onPress={() => void openLink(props.meta.consoleUrl)}
            />
          ) : null;
        }}
        <SettingsButton
          testID="desk-add-provider-submit"
          variant="primary"
          label={
            verifying
              ? "Checking…"
              : failed() && !rejected()
                ? "Try again"
                : replacing
                  ? "Replace"
                  : "Connect"
          }
          disabled={verifying || empty() || rejected() || props.mismatch() !== undefined}
          onPress={() => props.onSubmit()}
        />
      </View>
    </View>
  );
}
