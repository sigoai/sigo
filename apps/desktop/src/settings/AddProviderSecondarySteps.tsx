import { type Accessor, openUrl, signal, Text, View } from "nsh";

import {
  Dialog,
  Icon,
  ProviderMark,
  SettingsButton,
  SettingsDialogBody,
  SettingsField,
  SettingsInput,
  SettingsMenuButton,
  SettingsRow,
  SettingsSection,
} from "../ui/index.ts";
import { credentialTrouble, joinNames, type ReplacementModel } from "./model-usage.ts";
import {
  BYOK_PROVIDERS,
  CODING_PLAN_CATALOG,
  type ModelAccessOverviewData,
  type ModelCredentialSummaryData,
  type ProviderMeta,
} from "./models-types.ts";

const PLAN_STATES: Readonly<Record<string, string>> = {
  ready: "Ready",
  sign_in_required: "Sign in",
  quota_exhausted: "Limit reached",
};

export interface ProviderListStepProps {
  readonly overview: ModelAccessOverviewData | undefined;
  readonly onSelectCodingPlan: (planId: string) => void;
  readonly onSelectByokProvider: (providerId: string) => void;
  readonly onSelectCustomEndpoint: () => void;
}

export function ProviderListStep(props: ProviderListStepProps) {
  const planState = (id: string) =>
    PLAN_STATES[props.overview?.codingPlans.find((plan) => plan.codingPlan === id)?.state ?? ""];
  const connected = (id: string) =>
    props.overview?.credentials.some((credential) => credential.provider === id);
  return (
    <>
      <SettingsSection title="Plans you already pay for">
        {CODING_PLAN_CATALOG.map(({ id, name }) => (
          <SettingsRow
            testID={`desk-add-provider-coding-${id}`}
            mark={<ProviderMark provider={id} />}
            title={name}
            value={planState(id)}
            chevron="page"
            onPress={() => props.onSelectCodingPlan(id)}
          />
        ))}
      </SettingsSection>
      <SettingsSection title="API keys">
        {BYOK_PROVIDERS.map(({ id, name }) => (
          <SettingsRow
            testID={`desk-add-provider-byok-${id}`}
            mark={<ProviderMark provider={id} />}
            title={name}
            value={connected(id) ? "Connected" : undefined}
            chevron="page"
            onPress={() => props.onSelectByokProvider(id)}
          />
        ))}
      </SettingsSection>
      <SettingsSection title="Your own server">
        <SettingsRow
          testID="desk-add-provider-custom-row"
          mark={<ProviderMark provider="custom" />}
          title="Ollama, LM Studio, vLLM or a gateway"
          chevron="page"
          onPress={() => props.onSelectCustomEndpoint()}
        />
      </SettingsSection>
    </>
  );
}

const PROTOCOLS = { openai: "OpenAI API", anthropic: "Anthropic API" } as const;
export type CustomProtocol = keyof typeof PROTOCOLS;

export interface CustomEndpointStepProps {
  readonly baseUrl: Accessor<string>;
  readonly onBaseUrlChange: (value: string) => void;
  readonly protocol: Accessor<CustomProtocol>;
  readonly onProtocolChange: (value: CustomProtocol) => void;
  readonly apiKeyDraft: Accessor<string>;
  readonly onApiKeyChange: (value: string) => void;
  readonly models: Accessor<readonly string[]>;
  readonly model: Accessor<string>;
  readonly onSelectModel: (value: string) => void;
  readonly busy: Accessor<boolean>;
  readonly error: Accessor<string>;
  readonly onDiscover: () => void;
  readonly onSubmit: () => void;
}

export function CustomEndpointStep(props: CustomEndpointStepProps) {
  return (
    <>
      <SettingsField label="Server address">
        <SettingsInput
          testID="desk-add-provider-custom-url"
          value={props.baseUrl()}
          placeholder="http://127.0.0.1:11434/v1"
          autoCorrect={false}
          autoCapitalize="none"
          accessibilityLabel="Server address"
          onChange={({ value }) => props.onBaseUrlChange(value)}
        />
      </SettingsField>
      <SettingsField label="API key" note="Optional">
        <SettingsInput
          testID="desk-add-provider-custom-key"
          mono
          masked
          value={props.apiKeyDraft()}
          autoCorrect={false}
          autoCapitalize="none"
          accessibilityLabel="API key, optional"
          onChange={({ value }) => props.onApiKeyChange(value)}
        />
      </SettingsField>
      <View class="flex-col">
        <SettingsRow title="Speaks">
          <SettingsMenuButton
            testID="desk-add-provider-protocol"
            menuId="desk-add-provider-protocol"
            label={PROTOCOLS[props.protocol()]}
            accessibilityLabel={`Speaks, ${PROTOCOLS[props.protocol()]}`}
            items={() =>
              (["openai", "anthropic"] as const).map((id) => ({
                id,
                label: PROTOCOLS[id],
                checked: props.protocol() === id,
                onSelect: () => props.onProtocolChange(id),
              }))
            }
          />
        </SettingsRow>
        <SettingsRow title="Model" description="The model must be able to call tools">
          {() =>
            props.models().length > 0 ? (
              <SettingsMenuButton
                testID="desk-add-provider-custom-model"
                menuId="desk-add-provider-custom-model"
                label={props.model()}
                accessibilityLabel={`Model, ${props.model()}`}
                items={() =>
                  props.models().map((id) => ({
                    id,
                    label: id,
                    checked: props.model() === id,
                    onSelect: () => props.onSelectModel(id),
                  }))
                }
              />
            ) : (
              <SettingsButton
                testID="desk-add-provider-discover"
                label={props.busy() ? "Looking…" : "Find models"}
                disabled={props.busy() || props.baseUrl().trim() === ""}
                onPress={() => props.onDiscover()}
              />
            )
          }
        </SettingsRow>
        {() =>
          props.error() ? (
            <Text role="alert" class="text-(--text-label) text-status-attention">
              {props.error()}
            </Text>
          ) : null
        }
      </View>
      <View class="flex-row justify-end">
        <SettingsButton
          testID="desk-add-provider-submit-custom"
          variant="primary"
          label={props.busy() && props.model() ? "Checking…" : "Connect"}
          disabled={props.busy() || props.model() === ""}
          onPress={() => props.onSubmit()}
        />
      </View>
    </>
  );
}

export interface ManageProviderStepProps {
  readonly meta: ProviderMeta;
  readonly computerName: string;
  readonly credential: ModelCredentialSummaryData;
  readonly usedBy: readonly string[];
  readonly balance?: string | undefined;
  /** What the last check said, until the page closes. */
  readonly checked: Accessor<string>;
  readonly busy: Accessor<boolean>;
  readonly onRecheck: () => void;
  readonly onReplace: () => void;
  readonly onDisconnect: () => void;
}

export function ManageProviderStep(props: ManageProviderStepProps) {
  const { name, consoleUrl, host } = props.meta;
  const { keyLast4, status, baseUrl } = props.credential;
  return (
    <View testID="desk-add-provider-manage" class="flex-col gap-[26px]">
      <View class="flex-col">
        <SettingsRow
          title="Status"
          role="status"
          value={props.checked() || (credentialTrouble(status) ?? "Working")}
        />
        <SettingsRow
          title="Key"
          detail={
            <Text class="font-mono text-(--text-label) text-fg-subtle">
              {keyLast4 ? `••••${keyLast4}` : "No key"}
            </Text>
          }
        >
          <SettingsButton
            testID="desk-add-provider-replace-btn"
            label="Replace…"
            accessibilityLabel={`Replace ${name} key`}
            onPress={() => props.onReplace()}
          />
        </SettingsRow>
        <SettingsRow title="Used by" value={props.usedBy.join(", ") || "No Bot yet"} />
        {consoleUrl ? (
          <SettingsRow title="Spending" value={props.balance}>
            <SettingsButton
              external
              label={`${name} Console`}
              onPress={() => void openUrl(consoleUrl)}
            />
          </SettingsRow>
        ) : null}
      </View>
      <View class="flex-col">
        <SettingsRow title="Check the key again">
          <SettingsButton
            testID="desk-add-provider-recheck-btn"
            label={props.busy() ? "Checking…" : "Check"}
            accessibilityLabel="Check the key again"
            disabled={props.busy()}
            onPress={() => props.onRecheck()}
          />
        </SettingsRow>
        <SettingsRow title={`Disconnect ${name}`}>
          <SettingsButton
            testID="desk-add-provider-disconnect-btn"
            label="Disconnect…"
            accessibilityLabel={`Disconnect ${name}`}
            onPress={() => props.onDisconnect()}
          />
        </SettingsRow>
      </View>
      <Text class="text-(--text-label) text-fg-subtle">
        {`The key is encrypted on ${props.computerName} and only sent to ${consoleUrl ? host : baseUrl}`}
      </Text>
    </View>
  );
}

export function ConnectedProviderStep(props: {
  readonly computerName: string;
  readonly modelLabel: string;
  readonly onDone: () => void;
}) {
  return (
    <View testID="desk-add-provider-connected" class="flex-col gap-[26px]">
      <SettingsRow
        role="status"
        title="Connected"
        description={`Bots on ${props.computerName} can use ${props.modelLabel}`}
      >
        <Icon name="check" size="md" />
      </SettingsRow>
      <View class="flex-row justify-end">
        <SettingsButton
          testID="desk-add-provider-done"
          variant="primary"
          label="Done"
          onPress={() => props.onDone()}
        />
      </View>
    </View>
  );
}

/** Bots that lose this key switch in the same step, so none is left without a model. */
export function DisconnectProviderDialog(props: {
  readonly providerName: string;
  readonly computerName: string;
  readonly usedBy: readonly string[];
  readonly replacements: readonly ReplacementModel[];
  readonly busy: Accessor<boolean>;
  readonly error: Accessor<string>;
  readonly onCancel: () => void;
  readonly onConfirm: (replacement: ReplacementModel | undefined) => void;
}) {
  const chosen = signal(props.replacements[0]);
  const inUse = props.usedBy.length > 0;
  const one = props.usedBy.length === 1;
  const deleted = `The key is deleted from ${props.computerName}.`;
  return (
    <Dialog
      open
      size="confirm"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={`Disconnect ${props.providerName}?`}
      testID="desk-add-provider-disconnect"
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
    >
      <SettingsDialogBody
        title={`Disconnect ${props.providerName}?`}
        description={
          inUse
            ? `${deleted} ${joinNames(props.usedBy)} ${one ? "needs" : "need"} another model.`
            : deleted
        }
        actions={
          <>
            <SettingsButton
              inset
              testID="desk-add-provider-disconnect-cancel"
              label="Cancel"
              onPress={() => props.onCancel()}
            />
            <SettingsButton
              testID="desk-add-provider-disconnect-confirm"
              variant="danger"
              label="Disconnect"
              disabled={props.busy() || (inUse && !chosen())}
              onPress={() => props.onConfirm(inUse ? chosen() : undefined)}
            />
          </>
        }
      >
        {inUse ? (
          <SettingsRow
            title={one ? "It switches to" : "They switch to"}
            value={props.replacements.length === 0 ? "Connect another model first" : undefined}
          >
            {props.replacements.length > 0 ? (
              <SettingsMenuButton
                testID="desk-add-provider-replacement"
                menuId="desk-add-provider-replacement"
                label={chosen()?.label ?? ""}
                accessibilityLabel={`Switch to ${chosen()?.label ?? ""}`}
                items={() =>
                  props.replacements.map((model) => ({
                    id: model.id,
                    label: model.label,
                    checked: chosen()?.id === model.id,
                    onSelect: () => chosen.set(model),
                  }))
                }
              />
            ) : null}
          </SettingsRow>
        ) : null}
        {() =>
          props.error() ? (
            <Text role="alert" class="text-(--text-label) text-danger">
              {props.error()}
            </Text>
          ) : null
        }
      </SettingsDialogBody>
    </Dialog>
  );
}
