import { type Accessor, computed, effect, signal, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputersSnapshot,
  type SidebarBotsSliceVm,
  SigoModels,
} from "sigo-native";

import { parseJsonRecord } from "../platform/json-record.ts";
import {
  ProviderMark,
  SettingsButton,
  SettingsEmpty,
  SettingsLoading,
  SettingsNotice,
  SettingsRow,
  toast,
} from "../ui/index.ts";
import { AddProviderInlinePanel } from "./AddProviderInlinePanel.tsx";
import { botsUsing } from "./model-usage.ts";
import {
  type AddProviderStep,
  getProviderMeta,
  type ModelAccessOverviewData,
  type ModelCredentialBalanceData,
  type ModelCredentialSummaryData,
  type ModelsComputerOverviewEntry,
  parseCredentialBalanceJson,
  parseOverviewJson,
} from "./models-types.ts";
import { ModelsComputerSection } from "./ModelsComputerSection.tsx";
import { createLoadCounter } from "./plan-usage-helpers.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export interface ModelsSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly initialEntries?: Accessor<readonly ModelsComputerOverviewEntry[] | undefined>;
  readonly initialLoading?: Accessor<boolean>;
  readonly initialError?: Accessor<string>;
  readonly onLoadOverview?: (environmentId: string) => Promise<ModelAccessOverviewData>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
}

interface ProviderFlow {
  readonly entry: ModelsComputerOverviewEntry;
  readonly step: AddProviderStep;
  readonly providerId?: string;
  readonly credential?: ModelCredentialSummaryData;
}

/** Offered first when no model is connected. */
const QUICK_START = [
  { id: "claude-code", name: "Claude Code", what: "Your Claude plan", plan: true },
  { id: "codex", name: "Codex", what: "Your ChatGPT plan", plan: true },
  { id: "anthropic", name: getProviderMeta("anthropic").name, what: "API key", plan: false },
  { id: "openrouter", name: getProviderMeta("openrouter").name, what: "API key", plan: false },
] as const;

/**
 * What Bots think with, by the computer that holds the key (`DeskModels.dc.html`, ADR-0070,
 * Decision 0167). A row opens its details; Add provider is a page of its own.
 */
export function ModelsSettingsPage(props: ModelsSettingsPageProps) {
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const entries = signal<readonly ModelsComputerOverviewEntry[]>(props.initialEntries?.() ?? []);
  const loading = signal<boolean>(props.initialLoading?.() ?? false);
  const errorMessage = signal<string>(props.initialError?.() ?? "");
  const activeFlow = signal<ProviderFlow | undefined>(undefined);
  const loadCounter = createLoadCounter();

  const botNameById = computed(() => {
    const map = new Map<string, string>();
    const slice = props.sidebarBots?.();
    if (!slice) return map;
    for (const bot of [...slice.activeBots, ...slice.pausedBots]) {
      map.set(bot.botId, bot.name);
    }
    return map;
  });

  async function loadAllOverviews() {
    if (!signedIn()) return;
    if (props.initialEntries?.() !== undefined) {
      entries.set(props.initialEntries() ?? []);
      loading.set(false);
      errorMessage.set("");
      return;
    }
    const gen = loadCounter.next();
    loading.set(true);
    errorMessage.set("");
    try {
      const computerList = props.computers?.().computers ?? [];
      const targets =
        computerList.length > 0
          ? computerList.map((c) => ({
              environmentId: c.environmentId,
              name: c.name,
              isLocal: c.isSelf,
              online: c.status === "online",
            }))
          : [{ environmentId: "local", name: "This computer", isLocal: true, online: true }];

      const loaded: ModelsComputerOverviewEntry[] = [];
      let anySuccess = false;
      for (const target of targets) {
        if (!target.online) {
          loaded.push({ ...target });
          continue;
        }
        try {
          const overview = props.onLoadOverview
            ? await props.onLoadOverview(target.environmentId)
            : parseOverviewJson(await SigoModels.getOverview(target.environmentId, ""));
          anySuccess = true;
          const balances: Record<string, ModelCredentialBalanceData> = {};
          for (const cred of overview.credentials) {
            try {
              const rawBal = await SigoModels.getCredentialBalance(target.environmentId, cred.id);
              const parsedBal = parseCredentialBalanceJson(rawBal);
              if (parsedBal?.status === "available") {
                balances[cred.id] = parsedBal;
              }
            } catch {
              // Balance lookup is optional per provider.
            }
          }
          loaded.push({ ...target, overview, balances });
        } catch {
          loaded.push({ ...target });
        }
      }
      if (!loadCounter.isCurrent(gen)) return;
      if (!anySuccess && targets.some((t) => t.online)) {
        errorMessage.set("Check that this computer is online");
      } else {
        entries.set(loaded);
      }
    } catch (err) {
      if (!loadCounter.isCurrent(gen)) return;
      errorMessage.set(err instanceof Error ? err.message : "Check your network");
    } finally {
      if (loadCounter.isCurrent(gen)) loading.set(false);
    }
  }

  effect(() => {
    const provided = props.initialEntries?.();
    if (provided !== undefined) {
      entries.set(provided);
      return;
    }
    if (props.initialLoading?.() || props.initialError?.()) {
      loading.set(Boolean(props.initialLoading?.()));
      errorMessage.set(props.initialError?.() ?? "");
      return;
    }
    if (signedIn()) {
      void loadAllOverviews();
    } else {
      entries.set([]);
      loading.set(false);
      errorMessage.set("");
      activeFlow.set(undefined);
    }
  });

  async function handleStartCodingPlanSignIn(environmentId: string, codingPlan: string) {
    try {
      const raw = await SigoModels.startCodingPlanSignIn(environmentId, codingPlan);
      const command = parseJsonRecord(raw)["command"];
      toast({
        title:
          typeof command === "string" && command.length > 0
            ? `Finish signing in in the terminal that runs ${command}`
            : "Finish signing in in the new terminal",
      });
      activeFlow.set(undefined);
    } catch {
      toast({ title: "Couldn't open the sign-in terminal", tone: "danger" });
    }
  }

  const hasAnyConnected = computed(() =>
    entries().some(
      ({ overview }) =>
        overview &&
        (overview.credentials.length > 0 ||
          overview.codingPlans.some(({ state }) => state !== "not_found")),
    ),
  );
  /** New models go to this computer unless someone picks another. */
  const target = () => entries().find(({ isLocal }) => isLocal) ?? entries()[0];

  function openFlow(step: AddProviderStep, providerId?: string) {
    const entry = target();
    if (entry) activeFlow.set({ entry, step, ...(providerId && { providerId }) });
  }

  return <>{() => view()}</>;

  function view() {
    const flow = activeFlow();
    if (flow && signedIn()) {
      return (
        <AddProviderInlinePanel
          entry={flow.entry}
          computers={entries().filter(({ online }) => online)}
          initialStep={flow.step}
          {...(flow.providerId ? { initialProviderId: flow.providerId } : {})}
          {...(flow.credential ? { initialCredential: flow.credential } : {})}
          usedBy={(credentialId) =>
            botsUsing(
              flow.entry.overview,
              botNameById(),
              (slot) => slot.credentialId === credentialId,
            )
          }
          onSelectComputer={(entry) => activeFlow.set({ entry, step: "list" })}
          onClose={() => activeFlow.set(undefined)}
          onChanged={() => void loadAllOverviews()}
          onStartCodingPlanSignIn={(plan) =>
            void handleStartCodingPlanSignIn(flow.entry.environmentId, plan)
          }
        />
      );
    }
    return (
      <SettingsPageFrame
        title="Models"
        action={
          signedIn() && hasAnyConnected() && !loading() && !errorMessage() ? (
            <SettingsButton
              testID="desk-settings-models-add"
              icon="plus"
              label="Add provider"
              onPress={() => openFlow("list")}
            />
          ) : null
        }
      >
        <View testID="desk-settings-page-models" class="flex-col gap-[26px]">
          {() => content()}
        </View>
      </SettingsPageFrame>
    );
  }

  function content() {
    if (!signedIn()) {
      return (
        <SettingsEmpty
          testID="desk-settings-signed-out-models"
          text="Sign in to connect models for your Bots"
        >
          <SettingsButton
            testID="desk-settings-models-go-account"
            variant="primary"
            label="Sign in"
            onPress={() => props.onNavigateSection?.("account")}
          />
        </SettingsEmpty>
      );
    }
    if (loading()) {
      return <SettingsLoading testID="desk-settings-models-loading" label="Loading models" />;
    }
    if (errorMessage()) {
      return (
        <SettingsNotice
          testID="desk-settings-models-error"
          role="alert"
          title="Couldn't load models"
          description={errorMessage()}
        >
          <SettingsButton
            testID="desk-settings-models-retry"
            inset
            variant="fix"
            label="Try again"
            onPress={() => void loadAllOverviews()}
          />
        </SettingsNotice>
      );
    }
    if (!hasAnyConnected()) return quickStart();
    return entries().map((entry) => (
      <ModelsComputerSection
        entry={entry}
        botNameById={botNameById()}
        onSignInCodingPlan={(plan) => void handleStartCodingPlanSignIn(entry.environmentId, plan)}
        onOpenCredential={(credential, step) => activeFlow.set({ entry, step, credential })}
      />
    ));
  }

  function quickStart() {
    return (
      <View testID="desk-settings-models-empty" class="flex-col gap-[26px]">
        <SettingsEmpty text="Connect a model so your Bots can answer" />
        <View class="flex-col">
          {QUICK_START.map(({ id, name, what, plan }) => (
            <SettingsRow
              testID={`desk-settings-models-quick-${id}`}
              mark={<ProviderMark provider={id} />}
              title={name}
              value={what}
              chevron="page"
              onPress={() => {
                if (plan) {
                  void handleStartCodingPlanSignIn(target()?.environmentId ?? "local", id);
                } else {
                  openFlow("connect", id);
                }
              }}
            />
          ))}
          <SettingsRow
            testID="desk-settings-models-empty-add"
            title="More providers"
            chevron="page"
            onPress={() => openFlow("list")}
          />
        </View>
      </View>
    );
  }
}
