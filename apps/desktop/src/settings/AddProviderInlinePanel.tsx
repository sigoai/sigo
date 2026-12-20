import { cleanup, computed, signal, Text, View } from "nsh";
import { SigoModels } from "sigo-native";

import { parseJsonRecord } from "../platform/json-record.ts";
import { IconButton, toast } from "../ui/index.ts";
import { AddProviderKeyForm } from "./AddProviderKeyForm.tsx";
import {
  ConnectedProviderStep,
  CustomEndpointStep,
  DisconnectProviderStep,
  ManageProviderStep,
  ProviderListStep,
} from "./AddProviderSecondarySteps.tsx";
import {
  type AddProviderErrorCode,
  type AddProviderStep,
  detectKeyProviderMismatch,
  getProviderMeta,
  mapRpcErrorToCode,
  type ModelCredentialSummaryData,
} from "./models-types.ts";

export interface AddProviderInlinePanelProps {
  readonly environmentId: string;
  readonly computerName: string;
  readonly initialStep?: AddProviderStep;
  readonly initialProviderId?: string;
  readonly initialError?: AddProviderErrorCode;
  readonly credential?: ModelCredentialSummaryData;
  readonly usedByNames?: readonly string[];
  readonly balanceFormatted?: string;
  readonly onClose: () => void;
  readonly onChanged?: () => void;
  readonly onStartCodingPlanSignIn?: (codingPlan: string) => void;
}

/**
 * Inline right-column provider setup, management, replacement, custom endpoint, and disconnect
 * flow (`DeskAddProvider.dc.html`, Decision 0039 & 0158, `DU-015`, SIGO-1120).
 *
 * Expands inside the Settings right column instead of stacking a second modal dialog.
 * API key plaintext lives strictly inside the local ephemeral signal and is cleared immediately
 * on submit, step change, cancel, or unmount. It is never written to view-model slices or logs.
 */
export function AddProviderInlinePanel(props: AddProviderInlinePanelProps) {
  const step = signal<AddProviderStep>(props.initialStep ?? "list");
  const providerId = signal<string>(
    props.initialProviderId ?? props.credential?.provider ?? "anthropic",
  );
  const errorCode = signal<AddProviderErrorCode>(props.initialError ?? "invalidKey");
  const apiKeyDraft = signal<string>("");
  const baseUrl = signal<string>("http://127.0.0.1:11434/v1");
  const protocol = signal<"openai" | "anthropic">("openai");
  const discoveredModels = signal<readonly string[]>([
    "qwen2.5-coder:32b",
    "llama3.3:70b",
    "deepseek-r1:32b",
  ]);
  const selectedCustomModel = signal<string>("qwen2.5-coder:32b");
  const busy = signal<boolean>(false);
  const recheckNotice = signal<string>("");

  function clearSecretDraft() {
    apiKeyDraft.set("");
  }

  cleanup(() => {
    clearSecretDraft();
  });

  const providerMeta = computed(() => getProviderMeta(providerId()));
  const mismatchMeta = computed(() => {
    const cur = step();
    if (cur === "wrongProvider") return getProviderMeta("openrouter");
    return detectKeyProviderMismatch(providerId(), apiKeyDraft());
  });

  function transitionTo(next: AddProviderStep) {
    if (next !== "connect" && next !== "filled" && next !== "replace" && next !== "custom") {
      clearSecretDraft();
    }
    step.set(next);
  }

  function handleClose() {
    clearSecretDraft();
    props.onClose();
  }

  async function submitKeyConnect() {
    const rawKey = apiKeyDraft().trim();
    if (!rawKey) return;
    const targetProvider = providerId();
    const isReplace = step() === "replace";
    busy.set(true);
    step.set("verifying");
    clearSecretDraft();
    try {
      if (isReplace && props.credential) {
        await SigoModels.replaceCredential(props.environmentId, props.credential.id, rawKey, "");
      } else {
        await SigoModels.connectCredential(
          props.environmentId,
          targetProvider,
          rawKey,
          providerMeta().defaultModel,
          "",
        );
      }
      props.onChanged?.();
      step.set("connected");
    } catch (err) {
      errorCode.set(mapRpcErrorToCode(err instanceof Error ? err.message : ""));
      step.set("failed");
    } finally {
      busy.set(false);
    }
  }

  async function discoverCustom() {
    const url = baseUrl().trim();
    if (!url) return;
    busy.set(true);
    try {
      const raw = await SigoModels.discoverCustomModels(
        props.environmentId,
        url,
        protocol(),
        apiKeyDraft().trim(),
      );
      const rawModels = parseJsonRecord(raw)["models"];
      const list = Array.isArray(rawModels)
        ? rawModels.filter((item): item is string => typeof item === "string")
        : [];
      discoveredModels.set(list);
      if (list[0]) selectedCustomModel.set(list[0]);
    } catch {
      toast({ title: "Could not discover models at that endpoint.", tone: "danger" });
    } finally {
      busy.set(false);
    }
  }

  async function submitCustomConnect() {
    const url = baseUrl().trim();
    if (!url) return;
    const rawKey = apiKeyDraft().trim();
    busy.set(true);
    clearSecretDraft();
    try {
      await SigoModels.connectCustomEndpoint(
        props.environmentId,
        url,
        protocol(),
        rawKey,
        selectedCustomModel(),
        "",
      );
      props.onChanged?.();
      step.set("connected");
    } catch (err) {
      errorCode.set(mapRpcErrorToCode(err instanceof Error ? err.message : ""));
      step.set("failed");
    } finally {
      busy.set(false);
    }
  }

  async function handleRecheck() {
    if (!props.credential) return;
    busy.set(true);
    recheckNotice.set("");
    try {
      const raw = await SigoModels.recheckCredential(props.environmentId, props.credential.id);
      const parsed = parseJsonRecord(raw);
      const ok = parsed["ok"] === true;
      const errorCode = parsed["errorCode"];
      const errCode = typeof errorCode === "string" ? errorCode : "error";
      recheckNotice.set(ok ? "Working · checked just now" : `Check failed (${errCode})`);
      props.onChanged?.();
    } catch {
      recheckNotice.set("Could not verify right now.");
    } finally {
      busy.set(false);
    }
  }

  async function handleDisconnect() {
    if (!props.credential) return;
    busy.set(true);
    try {
      await SigoModels.disconnectCredential(props.environmentId, props.credential.id, "");
      props.onChanged?.();
      handleClose();
    } catch {
      toast({ title: "Could not disconnect provider.", tone: "danger" });
    } finally {
      busy.set(false);
    }
  }

  const headerTitle = computed(() => {
    const meta = providerMeta();
    switch (step()) {
      case "list":
        return "Add provider";
      case "custom":
        return "Custom endpoint";
      case "connected":
        return `${meta.name} connected`;
      case "manage":
        return meta.name;
      case "replace":
        return `Replace ${meta.name} key`;
      case "disconnect":
        return `Disconnect ${meta.name}?`;
      default:
        return `Connect ${meta.name}`;
    }
  });

  const canGoBack = computed(() => {
    const cur = step();
    return cur !== "list" && cur !== "manage" && cur !== "connected";
  });

  return (
    <View
      testID="desk-add-provider-inline"
      class="rounded-(--radius-card) bg-surface-card border border-line-hair flex-col overflow-hidden"
    >
      <View class="px-4 py-3 border-b border-line-hair flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          {() =>
            canGoBack() ? (
              <IconButton
                testID="desk-add-provider-back"
                icon="chevron-left"
                size="sm"
                variant="ghost"
                accessibilityLabel="Back to providers"
                onPress={() => {
                  const cur = step();
                  transitionTo(cur === "replace" || cur === "disconnect" ? "manage" : "list");
                }}
              />
            ) : null
          }
          <Text
            testID="desk-add-provider-title"
            class="text-(--text-body-lg) font-semibold text-fg select-none"
          >
            {headerTitle}
          </Text>
        </View>
        <IconButton
          testID="desk-add-provider-close"
          icon="x"
          size="sm"
          variant="ghost"
          accessibilityLabel="Close"
          onPress={handleClose}
        />
      </View>

      <View class="p-4 flex-col gap-4">
        {() => {
          const cur = step();
          const meta = providerMeta();

          if (cur === "list") {
            return (
              <ProviderListStep
                computerName={props.computerName}
                onSelectCodingPlan={(planId) => props.onStartCodingPlanSignIn?.(planId)}
                onSelectByokProvider={(id) => {
                  providerId.set(id);
                  transitionTo("connect");
                }}
                onSelectCustomEndpoint={() => {
                  providerId.set("custom");
                  transitionTo("custom");
                }}
              />
            );
          }

          if (cur === "custom") {
            return (
              <CustomEndpointStep
                baseUrl={baseUrl}
                onBaseUrlChange={(val) => baseUrl.set(val)}
                protocol={protocol}
                onProtocolChange={(val) => protocol.set(val)}
                apiKeyDraft={apiKeyDraft}
                onApiKeyChange={(val) => apiKeyDraft.set(val)}
                discoveredModels={discoveredModels}
                selectedModel={selectedCustomModel}
                onSelectModel={(val) => selectedCustomModel.set(val)}
                busy={busy}
                onDiscover={() => void discoverCustom()}
                onCancel={handleClose}
                onSubmit={() => void submitCustomConnect()}
              />
            );
          }

          if (cur === "connected") {
            return (
              <ConnectedProviderStep
                computerName={props.computerName}
                defaultModelLabel={meta.defaultModelLabel}
                onDone={handleClose}
              />
            );
          }

          if (cur === "manage") {
            return (
              <ManageProviderStep
                meta={meta}
                computerName={props.computerName}
                {...(props.credential ? { credential: props.credential } : {})}
                {...(props.usedByNames ? { usedByNames: props.usedByNames } : {})}
                {...(props.balanceFormatted ? { balanceFormatted: props.balanceFormatted } : {})}
                recheckNotice={recheckNotice}
                busy={busy}
                onDisconnect={() => transitionTo("disconnect")}
                onRecheck={() => void handleRecheck()}
                onReplace={() => transitionTo("replace")}
              />
            );
          }

          if (cur === "disconnect") {
            return (
              <DisconnectProviderStep
                providerName={meta.name}
                computerName={props.computerName}
                busy={busy}
                onCancel={() => transitionTo("manage")}
                onConfirm={() => void handleDisconnect()}
              />
            );
          }

          const mismatch = mismatchMeta();
          return (
            <AddProviderKeyForm
              step={cur}
              meta={meta}
              computerName={props.computerName}
              {...(props.credential?.keyLast4
                ? { currentKeyLast4: props.credential.keyLast4 }
                : {})}
              apiKeyDraft={apiKeyDraft}
              onApiKeyChange={(val) => apiKeyDraft.set(val)}
              onClearKey={clearSecretDraft}
              {...(mismatch ? { mismatch } : {})}
              onSwitchProvider={(id) => {
                providerId.set(id);
                step.set("connect");
              }}
              errorCode={errorCode()}
              onCancel={handleClose}
              onSubmit={() => void submitKeyConnect()}
            />
          );
        }}
      </View>
    </View>
  );
}
