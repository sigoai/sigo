import { type Accessor, Text, View } from "nsh";
import { Input } from "nsh/base";

import { Button, Icon, IconButton } from "../ui/index.ts";
import {
  type AddProviderErrorCode,
  type AddProviderStep,
  formatErrorCopy,
  type ProviderMeta,
} from "./models-types.ts";

export interface AddProviderKeyFormProps {
  readonly step: AddProviderStep;
  readonly meta: ProviderMeta;
  readonly computerName: string;
  readonly currentKeyLast4?: string;
  readonly apiKeyDraft: Accessor<string>;
  readonly onApiKeyChange: (value: string) => void;
  readonly onClearKey: () => void;
  readonly mismatch?: ProviderMeta;
  readonly onSwitchProvider: (providerId: string) => void;
  readonly errorCode: AddProviderErrorCode;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}

export function AddProviderKeyForm(props: AddProviderKeyFormProps) {
  const isReplace = props.step === "replace";
  const isVerifying = props.step === "verifying";
  const isFailed = props.step === "failed";
  const errInfo = isFailed
    ? formatErrorCopy(props.errorCode, props.meta, props.computerName)
    : undefined;
  const fieldLabel = isReplace ? "New API key" : "API key";
  const submitLabel = isVerifying
    ? "Verifying..."
    : isReplace
      ? "Verify and replace"
      : "Verify and connect";

  return (
    <View class="flex-col gap-4">
      <Text class="text-(--text-label) text-fg-muted select-none">
        {isReplace
          ? "Paste the new key. Your current key keeps working until the new one passes."
          : `Paste an API key from ${props.meta.keyHost}. Sigo checks it with ${props.meta.name} before saving.`}
      </Text>

      {isReplace ? (
        <View class="px-3 py-2 rounded-(--radius-row) bg-fill-regular flex-row items-center justify-between">
          <Text class="text-(--text-label) text-fg-muted select-none">Current key</Text>
          <Text class="text-(--text-label) text-fg select-none">
            {`••••${props.currentKeyLast4 || "4f2a"}`}
          </Text>
        </View>
      ) : null}

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-label) font-semibold text-fg select-none">{fieldLabel}</Text>
        <View class="px-2.5 py-1.5 rounded-(--radius-row) bg-fill-regular border border-line-hair flex-row items-center gap-2">
          <View class="flex-1">
            <Input
              testID="desk-add-provider-api-key-input"
              value={props.apiKeyDraft()}
              masked
              autoCorrect={false}
              autoCapitalize="none"
              placeholder="Paste your key"
              accessibilityLabel={fieldLabel}
              onChange={(event) => props.onApiKeyChange(event.value)}
            />
          </View>
          {props.apiKeyDraft().length > 0 ? (
            <IconButton
              testID="desk-add-provider-clear-key"
              icon="x"
              size="sm"
              variant="ghost"
              accessibilityLabel="Clear key"
              onPress={props.onClearKey}
            />
          ) : null}
        </View>
      </View>

      {props.mismatch ? (
        <View
          testID="desk-add-provider-wrong-provider"
          role="status"
          class="px-3 py-2 rounded-(--radius-row) bg-fill-regular border border-line-hair flex-row items-center justify-between gap-2"
        >
          <Text class="flex-1 text-(--text-label) text-fg select-none">
            {`This looks like a ${props.mismatch.name} key.`}
          </Text>
          <Button
            testID="desk-add-provider-switch-provider"
            variant="secondary"
            size="sm"
            label={`Connect ${props.mismatch.name}`}
            accessibilityLabel={`Switch to ${props.mismatch.name}`}
            onPress={() => props.onSwitchProvider(props.mismatch!.id)}
          />
        </View>
      ) : null}

      {isFailed && errInfo ? (
        <View
          testID="desk-add-provider-error"
          role="alert"
          class="px-3 py-2.5 rounded-(--radius-row) bg-fill-regular border border-danger flex-row items-start gap-2"
        >
          <Icon name="alert-circle" size="sm" tone="danger" />
          <View class="flex-1 flex-col gap-0.5">
            <Text class="text-(--text-label) font-semibold text-danger select-none">
              {`${errInfo.title}.`}
            </Text>
            <Text class="text-(--text-label) text-fg-muted select-none">{errInfo.body}</Text>
          </View>
        </View>
      ) : null}

      {isVerifying ? (
        <View
          testID="desk-add-provider-verifying"
          role="status"
          class="flex-row items-center gap-2"
        >
          <Icon name="loader-2" size="sm" tone="muted" />
          <Text class="text-(--text-label) text-fg-muted select-none">
            {`${props.computerName} is sending a one-token test to ${props.meta.host}...`}
          </Text>
        </View>
      ) : null}

      <Text class="text-(--text-caption) text-fg-subtle select-none">
        {`Keys stay encrypted on ${props.computerName} and are only sent to ${props.meta.host}; Sigo's servers never see them.`}
      </Text>

      <View class="flex-row items-center justify-end gap-2 pt-2 border-t border-line-hair">
        <Button
          testID="desk-add-provider-cancel"
          variant="ghost"
          size="sm"
          label="Cancel"
          accessibilityLabel="Cancel"
          onPress={props.onCancel}
        />
        <Button
          testID="desk-add-provider-submit"
          variant="primary"
          size="sm"
          label={submitLabel}
          disabled={isVerifying || (!props.apiKeyDraft().trim() && props.step !== "filled")}
          accessibilityLabel={submitLabel}
          onPress={props.onSubmit}
        />
      </View>
    </View>
  );
}
