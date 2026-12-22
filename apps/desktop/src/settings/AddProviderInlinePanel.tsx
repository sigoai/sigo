import { cleanup, computed, signal, View } from "nsh";
import { SigoModels } from "sigo-native";

import { parseJsonRecord } from "../platform/json-record.ts";
import { SettingsMenuButton } from "../ui/index.ts";
import { AddProviderKeyForm } from "./AddProviderKeyForm.tsx";
import {
  ConnectedProviderStep,
  CustomEndpointStep,
  type CustomProtocol,
  DisconnectProviderDialog,
  ManageProviderStep,
  ProviderListStep,
} from "./AddProviderSecondarySteps.tsx";
import { replacementModels, type ReplacementModel } from "./model-usage.ts";
import {
  type AddProviderErrorCode,
  type AddProviderStep,
  detectKeyProviderMismatch,
  formatErrorCopy,
  getProviderMeta,
  mapRpcErrorToCode,
  type ModelCredentialSummaryData,
  type ModelsComputerOverviewEntry,
} from "./models-types.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export interface AddProviderInlinePanelProps {
  /** The computer that will hold the key. */
  readonly entry: ModelsComputerOverviewEntry;
  /** Computers online now, to pick from. */
  readonly computers?: readonly ModelsComputerOverviewEntry[];
  readonly initialStep?: AddProviderStep;
  readonly initialProviderId?: string;
  readonly initialCredential?: ModelCredentialSummaryData;
  /** Fixtures name these. */
  readonly initialError?: AddProviderErrorCode;
  readonly initialKey?: string;
  readonly initialModels?: readonly string[];
  readonly usedBy?: (credentialId: string) => readonly string[];
  readonly onSelectComputer?: (entry: ModelsComputerOverviewEntry) => void;
  readonly onClose: () => void;
  readonly onChanged?: () => void;
  readonly onStartCodingPlanSignIn?: (codingPlan: string) => void;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "");

/**
 * Connects a provider and looks after its key (`DeskAddProvider.dc.html`, ADR-0070, Decision 0167),
 * as a page inside Models.
 *
 * A key lives only in this component, and only until it is saved or the step changes. It never
 * reaches a view model or a log.
 */
export function AddProviderInlinePanel(props: AddProviderInlinePanelProps) {
  const environmentId = props.entry.environmentId;
  const computerName = props.entry.name;
  const firstStep = props.initialStep ?? "list";
  const step = signal<AddProviderStep>(firstStep);
  const credential = signal(props.initialCredential);
  const providerId = signal(
    props.initialProviderId ?? props.initialCredential?.provider ?? "anthropic",
  );
  const apiKey = signal(props.initialKey ?? "");
  const errorCode = signal<AddProviderErrorCode>(props.initialError ?? "invalidKey");
  const errorText = signal("");
  const checked = signal("");
  const busy = signal(false);

  const baseUrl = signal("http://127.0.0.1:11434/v1");
  const protocol = signal<CustomProtocol>("openai");
  const models = signal<readonly string[]>(props.initialModels ?? []);
  const model = signal(props.initialModels?.[0] ?? "");

  cleanup(() => apiKey.set(""));

  const meta = computed(() => getProviderMeta(providerId()));
  const mismatch = computed(() =>
    step() === "verifying" ? undefined : detectKeyProviderMismatch(providerId(), apiKey()),
  );

  function goTo(next: AddProviderStep) {
    apiKey.set("");
    errorText.set("");
    if (next === "list") credential.set(undefined);
    step.set(next);
  }

  function goBack() {
    const current = step();
    if (credential() && current !== "manage") goTo("manage");
    else if (current === "list" || firstStep !== "list") props.onClose();
    else goTo("list");
  }

  /** Runs one request at a time. A failure goes to `onError` as the provider's own reason. */
  async function attempt(work: () => Promise<void>, onError: (error: unknown) => void) {
    busy.set(true);
    errorText.set("");
    try {
      await work();
    } catch (error) {
      onError(error);
    } finally {
      busy.set(false);
    }
  }

  function submitKey() {
    const key = apiKey().trim();
    if (!key) return;
    const replaced = credential();
    step.set("verifying");
    void attempt(
      async () => {
        const { defaultModel } = meta();
        await (replaced
          ? SigoModels.replaceCredential(environmentId, replaced.id, key, "")
          : SigoModels.connectCredential(environmentId, providerId(), key, defaultModel, ""));
        goTo("connected");
        props.onChanged?.();
      },
      (error) => {
        errorCode.set(mapRpcErrorToCode(messageOf(error)));
        step.set("failed");
      },
    );
  }

  /** A change to the server makes the models found on it stale. */
  function forgetModels() {
    models.set([]);
    model.set("");
    errorText.set("");
  }

  function discoverModels() {
    void attempt(
      async () => {
        const raw = await SigoModels.discoverCustomModels(
          environmentId,
          baseUrl().trim(),
          protocol(),
          apiKey().trim(),
        );
        const found = parseJsonRecord(raw)["models"];
        const names = Array.isArray(found)
          ? found.filter((item): item is string => typeof item === "string")
          : [];
        models.set(names);
        model.set(names[0] ?? "");
        if (names.length === 0) errorText.set("This server has no models yet");
      },
      () => errorText.set(`${computerName} got no answer from this address`),
    );
  }

  function submitCustom() {
    void attempt(
      async () => {
        await SigoModels.connectCustomEndpoint(
          environmentId,
          baseUrl().trim(),
          protocol(),
          apiKey().trim(),
          model(),
          "",
        );
        goTo("connected");
        props.onChanged?.();
      },
      (error) => {
        const code = mapRpcErrorToCode(messageOf(error));
        const { title, help } = formatErrorCopy(code, meta(), computerName);
        errorText.set(`${title}. ${help}`);
      },
    );
  }

  function recheck(id: string) {
    checked.set("");
    void attempt(
      async () => {
        const { ok, errorCode: reason } = parseJsonRecord(
          await SigoModels.recheckCredential(environmentId, id),
        );
        const code = mapRpcErrorToCode(typeof reason === "string" ? reason : "");
        checked.set(
          ok === true ? "Working, checked now" : formatErrorCopy(code, meta(), computerName).title,
        );
        props.onChanged?.();
      },
      () => checked.set("Couldn't check it now"),
    );
  }

  function disconnect(id: string, replacement: ReplacementModel | undefined) {
    void attempt(
      async () => {
        await SigoModels.disconnectCredential(
          environmentId,
          id,
          replacement ? JSON.stringify(replacement.target) : "",
        );
        props.onClose();
        props.onChanged?.();
      },
      () => errorText.set(`Couldn't disconnect ${meta().name}. Nothing changed`),
    );
  }

  const title = () => {
    switch (step()) {
      case "list":
        return "Add provider";
      case "replace":
        return "Replace key";
      default:
        return meta().name;
    }
  };

  return (
    <SettingsPageFrame
      title={title()}
      onBack={step() === "connected" ? undefined : goBack}
      action={
        step() === "list" && (props.computers?.length ?? 0) > 1 ? (
          <SettingsMenuButton
            testID="desk-add-provider-computer"
            menuId="desk-add-provider-computer"
            label={`On ${computerName}`}
            accessibilityLabel={`Computer, ${computerName}`}
            items={() =>
              (props.computers ?? []).map((entry) => ({
                id: entry.environmentId,
                label: entry.name,
                checked: entry.environmentId === environmentId,
                onSelect: () => props.onSelectComputer?.(entry),
              }))
            }
          />
        ) : null
      }
    >
      <View testID="desk-add-provider-inline" class="flex-col gap-[26px]">
        {() => page(step())}
      </View>
    </SettingsPageFrame>
  );

  function page(current: AddProviderStep) {
    const { entry } = props;
    const saved = credential();
    if (current === "list") {
      return (
        <ProviderListStep
          overview={entry.overview}
          onSelectCodingPlan={(id) => props.onStartCodingPlanSignIn?.(id)}
          onSelectByokProvider={(id) => {
            const existing = entry.overview?.credentials.find(({ provider }) => provider === id);
            providerId.set(id);
            credential.set(existing);
            goTo(existing ? "manage" : "connect");
          }}
          onSelectCustomEndpoint={() => {
            providerId.set("custom");
            credential.set(undefined);
            goTo("custom");
          }}
        />
      );
    }
    if (current === "custom") {
      return (
        <CustomEndpointStep
          baseUrl={baseUrl}
          onBaseUrlChange={(value) => {
            baseUrl.set(value);
            forgetModels();
          }}
          protocol={protocol}
          onProtocolChange={(value) => {
            protocol.set(value);
            forgetModels();
          }}
          apiKeyDraft={apiKey}
          onApiKeyChange={(value) => apiKey.set(value)}
          models={models}
          model={model}
          onSelectModel={(value) => model.set(value)}
          busy={busy}
          error={errorText}
          onDiscover={discoverModels}
          onSubmit={submitCustom}
        />
      );
    }
    if (current === "connected") {
      return (
        <ConnectedProviderStep
          computerName={computerName}
          modelLabel={model() || meta().defaultModelLabel}
          onDone={() => props.onClose()}
        />
      );
    }
    if (saved && (current === "manage" || current === "disconnect")) {
      const usedBy = props.usedBy?.(saved.id) ?? [];
      return (
        <>
          <ManageProviderStep
            meta={meta()}
            computerName={computerName}
            credential={saved}
            usedBy={usedBy}
            balance={entry.balances?.[saved.id]?.formatted}
            checked={checked}
            busy={busy}
            onRecheck={() => recheck(saved.id)}
            onReplace={() => goTo("replace")}
            onDisconnect={() => goTo("disconnect")}
          />
          {current === "disconnect" ? (
            <DisconnectProviderDialog
              providerName={meta().name}
              computerName={computerName}
              usedBy={usedBy}
              replacements={replacementModels(entry.overview, saved)}
              busy={busy}
              error={errorText}
              onCancel={() => goTo("manage")}
              onConfirm={(replacement) => disconnect(saved.id, replacement)}
            />
          ) : null}
        </>
      );
    }
    return (
      <AddProviderKeyForm
        step={current}
        meta={meta()}
        computerName={computerName}
        {...(saved ? { replacing: saved } : {})}
        apiKeyDraft={apiKey}
        onApiKeyChange={(value) => apiKey.set(value)}
        mismatch={mismatch}
        onSwitchProvider={(id) => {
          const key = apiKey();
          providerId.set(id);
          credential.set(undefined);
          goTo("connect");
          apiKey.set(key);
        }}
        errorCode={errorCode()}
        onSubmit={submitKey}
      />
    );
  }
}
