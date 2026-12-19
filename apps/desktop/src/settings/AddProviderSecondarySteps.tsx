import { type Accessor, Text, View } from "nsh";
import { Input } from "nsh/base";

import { Button, Icon, StatusBadgeDot } from "../ui/index.ts";
import {
  BYOK_PROVIDERS,
  CODING_PLAN_CATALOG,
  type ModelCredentialSummaryData,
  type ProviderMeta,
} from "./models-types.ts";

export interface ProviderListStepProps {
  readonly computerName: string;
  readonly onSelectCodingPlan: (planId: string) => void;
  readonly onSelectByokProvider: (providerId: string) => void;
  readonly onSelectCustomEndpoint: () => void;
}

export function ProviderListStep(props: ProviderListStepProps) {
  return (
    <View class="flex-col gap-4">
      <Text class="text-(--text-label) text-fg-muted select-none">
        {`Connect a model on ${props.computerName}. Bots on that computer can use it right away.`}
      </Text>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-caption) font-semibold text-fg-muted select-none">
          Coding plans · use a subscription you already pay for
        </Text>
        <View class="rounded-(--radius-row) border border-line-hair flex-col overflow-hidden">
          <Each of={CODING_PLAN_CATALOG} key={(c) => c.id}>
            {(planAccessor, idx) => {
              const plan = planAccessor();
              return (
                <View
                  testID={`desk-add-provider-coding-${plan.id}`}
                  role="button"
                  focusable
                  accessibilityLabel={`Connect ${plan.name}`}
                  class={`px-3 py-2.5 flex-row items-center justify-between gap-3 hover:bg-fill-regular cursor-default ${
                    idx() > 0 ? "border-t border-line-hair" : ""
                  }`}
                  onPress={() => props.onSelectCodingPlan(plan.id)}
                >
                  <View class="flex-1 flex-col gap-0.5">
                    <Text class="text-(--text-body) text-fg select-none">{plan.name}</Text>
                    <Text class="text-(--text-label) text-fg-muted select-none">
                      {plan.description}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size="sm" tone="muted" />
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-caption) font-semibold text-fg-muted select-none">
          API keys · your provider bills you per token
        </Text>
        <View class="rounded-(--radius-row) border border-line-hair flex-col overflow-hidden">
          <Each of={BYOK_PROVIDERS} key={(p) => p.id}>
            {(provAccessor, idx) => {
              const prov = provAccessor();
              return (
                <View
                  testID={`desk-add-provider-byok-${prov.id}`}
                  role="button"
                  focusable
                  accessibilityLabel={`Connect ${prov.name}`}
                  class={`px-3 py-2.5 flex-row items-center justify-between gap-3 hover:bg-fill-regular cursor-default ${
                    idx() > 0 ? "border-t border-line-hair" : ""
                  }`}
                  onPress={() => props.onSelectByokProvider(prov.id)}
                >
                  <View class="flex-1 flex-col gap-0.5">
                    <Text class="text-(--text-body) text-fg select-none">{prov.name}</Text>
                    <Text class="text-(--text-label) text-fg-muted select-none">
                      {prov.description}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size="sm" tone="muted" />
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-caption) font-semibold text-fg-muted select-none">
          Self-hosted
        </Text>
        <View
          testID="desk-add-provider-custom-row"
          role="button"
          focusable
          accessibilityLabel="Connect Custom endpoint"
          class="rounded-(--radius-row) border border-line-hair px-3 py-2.5 flex-row items-center justify-between gap-3 hover:bg-fill-regular cursor-default"
          onPress={props.onSelectCustomEndpoint}
        >
          <View class="flex-1 flex-col gap-0.5">
            <Text class="text-(--text-body) text-fg select-none">Custom endpoint</Text>
            <Text class="text-(--text-label) text-fg-muted select-none">
              Ollama, LM Studio, vLLM or any OpenAI- or Anthropic-compatible server
            </Text>
          </View>
          <Icon name="chevron-right" size="sm" tone="muted" />
        </View>
      </View>
    </View>
  );
}

export interface CustomEndpointStepProps {
  readonly baseUrl: Accessor<string>;
  readonly onBaseUrlChange: (value: string) => void;
  readonly protocol: Accessor<"openai" | "anthropic">;
  readonly onProtocolChange: (value: "openai" | "anthropic") => void;
  readonly apiKeyDraft: Accessor<string>;
  readonly onApiKeyChange: (value: string) => void;
  readonly discoveredModels: Accessor<readonly string[]>;
  readonly selectedModel: Accessor<string>;
  readonly onSelectModel: (value: string) => void;
  readonly busy: Accessor<boolean>;
  readonly onDiscover: () => void;
  readonly onCancel: () => void;
  readonly onSubmit: () => void;
}

export function CustomEndpointStep(props: CustomEndpointStepProps) {
  return (
    <View class="flex-col gap-4">
      <Text class="text-(--text-label) text-fg-muted select-none">
        Any server that speaks the OpenAI or Anthropic API, such as Ollama, LM Studio, vLLM or a
        company gateway. The model must support tool calls.
      </Text>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-label) font-semibold text-fg select-none">Base URL</Text>
        <View class="px-2.5 py-1.5 rounded-(--radius-row) bg-fill-regular border border-line-hair">
          <Input
            testID="desk-add-provider-custom-url"
            value={props.baseUrl()}
            placeholder="http://127.0.0.1:11434/v1"
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel="Base URL"
            onChange={(event) => props.onBaseUrlChange(event.value)}
          />
        </View>
      </View>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-label) font-semibold text-fg select-none">Speaks</Text>
        <View role="radiogroup" accessibilityLabel="API format" class="flex-row gap-2">
          <Button
            testID="desk-add-provider-proto-openai"
            variant={props.protocol() === "openai" ? "primary" : "secondary"}
            size="sm"
            label="OpenAI API"
            accessibilityLabel="OpenAI API"
            onPress={() => props.onProtocolChange("openai")}
          />
          <Button
            testID="desk-add-provider-proto-anthropic"
            variant={props.protocol() === "anthropic" ? "primary" : "secondary"}
            size="sm"
            label="Anthropic API"
            accessibilityLabel="Anthropic API"
            onPress={() => props.onProtocolChange("anthropic")}
          />
        </View>
      </View>

      <View class="flex-col gap-1.5">
        <Text class="text-(--text-label) font-semibold text-fg select-none">
          API key · optional
        </Text>
        <View class="px-2.5 py-1.5 rounded-(--radius-row) bg-fill-regular border border-line-hair">
          <Input
            testID="desk-add-provider-custom-key"
            value={props.apiKeyDraft()}
            masked
            autoCorrect={false}
            autoCapitalize="none"
            placeholder="Optional API key"
            accessibilityLabel="API key"
            onChange={(event) => props.onApiKeyChange(event.value)}
          />
        </View>
      </View>

      <View class="flex-col gap-1.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-(--text-label) font-semibold text-fg select-none">
            {`Model · ${props.discoveredModels().length} found`}
          </Text>
          <Button
            testID="desk-add-provider-discover"
            variant="ghost"
            size="sm"
            label="Discover"
            accessibilityLabel="Discover models"
            onPress={props.onDiscover}
          />
        </View>
        <View
          role="listbox"
          accessibilityLabel="Model"
          class="rounded-(--radius-row) border border-line-hair flex-col overflow-hidden"
        >
          <Each of={props.discoveredModels()} key={(m) => m}>
            {(modelIdAccessor, idx) => {
              const modelId = modelIdAccessor();
              const selected = () => props.selectedModel() === modelId;
              return (
                <View
                  testID={`desk-add-provider-custom-model-${modelId}`}
                  role="option"
                  focusable
                  accessibilityLabel={modelId}
                  accessibilityState={{ selected: selected() }}
                  class={`px-3 py-2 flex-row items-center justify-between cursor-default ${
                    idx() > 0 ? "border-t border-line-hair" : ""
                  } ${selected() ? "bg-fill-selected" : "hover:bg-fill-regular"}`}
                  onPress={() => props.onSelectModel(modelId)}
                >
                  <Text class="text-(--text-body) text-fg select-none">{modelId}</Text>
                  {selected() ? <Icon name="check" size="sm" tone="accent" /> : null}
                </View>
              );
            }}
          </Each>
        </View>
      </View>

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
          testID="desk-add-provider-submit-custom"
          variant="primary"
          size="sm"
          label="Verify and connect"
          disabled={props.busy()}
          accessibilityLabel="Verify and connect"
          onPress={props.onSubmit}
        />
      </View>
    </View>
  );
}

export interface ManageProviderStepProps {
  readonly meta: ProviderMeta;
  readonly computerName: string;
  readonly credential?: ModelCredentialSummaryData;
  readonly usedByNames?: readonly string[];
  readonly balanceFormatted?: string;
  readonly recheckNotice: Accessor<string>;
  readonly busy: Accessor<boolean>;
  readonly onDisconnect: () => void;
  readonly onRecheck: () => void;
  readonly onReplace: () => void;
}

export function ManageProviderStep(props: ManageProviderStepProps) {
  const last4 = () => props.credential?.keyLast4 || "4f2a";
  const usedBy = () =>
    props.usedByNames && props.usedByNames.length > 0 ? props.usedByNames.join(", ") : "No Bot yet";

  return (
    <View testID="desk-add-provider-manage" class="flex-col gap-4">
      <View class="rounded-(--radius-row) border border-line-hair flex-col">
        <View class="px-3 py-2 flex-row items-center justify-between">
          <Text class="text-(--text-label) text-fg-muted select-none">Status</Text>
          <View class="flex-row items-center gap-1.5">
            <StatusBadgeDot tone={props.credential?.status === "working" ? "done" : "attention"} />
            <Text class="text-(--text-label) text-fg select-none">
              {props.recheckNotice() ||
                (props.credential?.status === "working"
                  ? "Working"
                  : props.credential?.status || "Working")}
            </Text>
          </View>
        </View>
        <View class="border-t border-line-hair px-3 py-2 flex-row items-center justify-between">
          <Text class="text-(--text-label) text-fg-muted select-none">API key</Text>
          <Text class="text-(--text-label) text-fg select-none">{`••••${last4()}`}</Text>
        </View>
        <View class="border-t border-line-hair px-3 py-2 flex-row items-center justify-between">
          <Text class="text-(--text-label) text-fg-muted select-none">Saved on</Text>
          <Text class="text-(--text-label) text-fg select-none">
            {`${props.computerName} · encrypted`}
          </Text>
        </View>
        <View class="border-t border-line-hair px-3 py-2 flex-row items-center justify-between">
          <Text class="text-(--text-label) text-fg-muted select-none">Used by</Text>
          <Text class="text-(--text-label) text-fg select-none">{usedBy()}</Text>
        </View>
        {props.balanceFormatted ? (
          <View class="border-t border-line-hair px-3 py-2 flex-row items-center justify-between">
            <Text class="text-(--text-label) text-fg-muted select-none">Balance</Text>
            <Text class="text-(--text-label) text-fg select-none">{props.balanceFormatted}</Text>
          </View>
        ) : null}
      </View>

      <View class="flex-row items-center justify-between gap-2 pt-2 border-t border-line-hair">
        <Button
          testID="desk-add-provider-disconnect-btn"
          variant="danger"
          size="sm"
          label="Disconnect"
          accessibilityLabel={`Disconnect ${props.meta.name}`}
          onPress={props.onDisconnect}
        />
        <View class="flex-row items-center gap-2">
          <Button
            testID="desk-add-provider-recheck-btn"
            variant="secondary"
            size="sm"
            label="Check again"
            disabled={props.busy()}
            accessibilityLabel="Check credential again"
            onPress={props.onRecheck}
          />
          <Button
            testID="desk-add-provider-replace-btn"
            variant="primary"
            size="sm"
            label="Replace key"
            accessibilityLabel={`Replace ${props.meta.name} key`}
            onPress={props.onReplace}
          />
        </View>
      </View>
    </View>
  );
}

export function ConnectedProviderStep(props: {
  readonly computerName: string;
  readonly defaultModelLabel: string;
  readonly onDone: () => void;
}) {
  return (
    <View testID="desk-add-provider-connected" class="flex-col gap-4">
      <View class="flex-row items-center gap-2">
        <Icon name="check-circle-2" size="md" tone="accent" />
        <Text class="flex-1 text-(--text-body) text-fg select-none">
          {`The key works on ${props.computerName}. Bots on this computer can now use ${props.defaultModelLabel}.`}
        </Text>
      </View>
      <View class="flex-row justify-end pt-2 border-t border-line-hair">
        <Button
          testID="desk-add-provider-done"
          variant="primary"
          size="sm"
          label="Done"
          accessibilityLabel="Done"
          onPress={props.onDone}
        />
      </View>
    </View>
  );
}

export function DisconnectProviderStep(props: {
  readonly providerName: string;
  readonly computerName: string;
  readonly busy: Accessor<boolean>;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <View testID="desk-add-provider-disconnect" class="flex-col gap-4">
      <Text class="text-(--text-body) text-fg-muted select-none">
        {`The key is deleted from ${props.computerName}. Bots using it will switch to their fallback model.`}
      </Text>
      <View class="flex-row items-center justify-end gap-2 pt-2 border-t border-line-hair">
        <Button
          testID="desk-add-provider-disconnect-cancel"
          variant="ghost"
          size="sm"
          label="Cancel"
          accessibilityLabel="Cancel"
          onPress={props.onCancel}
        />
        <Button
          testID="desk-add-provider-disconnect-confirm"
          variant="danger"
          size="sm"
          label={`Disconnect ${props.providerName}`}
          disabled={props.busy()}
          accessibilityLabel={`Confirm disconnect ${props.providerName}`}
          onPress={props.onConfirm}
        />
      </View>
    </View>
  );
}
