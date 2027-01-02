import { buildPageAddress } from "@sigo/commands";
import { type Accessor, cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import { Window } from "nsh/desktop";
import {
  type AccountSnapshot,
  type ComputersSnapshot,
  type ManualRevocationVm,
  type SidebarBotItemSliceVm,
  type SidebarBotsSliceVm,
  SigoConnectors,
  type SigoConnectorsModule,
  SigoWebSurface,
  type WebSurfaceSnapshot,
} from "sigo-native";

import {
  BotMark,
  openLink,
  SettingsButton,
  SettingsEmpty,
  SettingsLoading,
  SettingsNotice,
  SettingsRow,
  toastFailure,
} from "../ui/index.ts";
import { type ConnectionRowData, connectionRows, withUsesByName } from "./connectors-model.ts";
import {
  type ConnectorsComputer,
  ConnectorsComputerSection,
} from "./ConnectorsComputerSection.tsx";
import { DisconnectConnectorDialog } from "./DisconnectConnectorDialog.tsx";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export interface ConnectorsSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
  /** Replaced by fixtures. */
  readonly source?: SigoConnectorsModule;
  readonly onOpenPage?: (tabId: string, route: string, title: string) => void;
  /** Fixtures draw a state that takes time or a press. */
  readonly initial?: {
    readonly slow?: boolean;
    /** The connection whose question is open. */
    readonly asking?: string;
    /** Its answer was `Disconnect`. */
    readonly confirmed?: boolean;
  };
}

interface ListedComputer {
  readonly environmentId: string;
  readonly name: string;
  readonly online: boolean;
}

interface Asking {
  readonly computer: ConnectorsComputer;
  readonly row: ConnectionRowData;
}

interface Leftover extends Readonly<ManualRevocationVm> {
  readonly service: string;
  readonly computerName: string;
}

/** After this the page says that it still waits. */
const SLOW_MS = 5_000;
/** The Web page that signs in again or reviews. It closes when it is done. */
const FIX_TAB = "connector";

/** What each computer answered last, so that its rows stay when it goes offline. */
const last = { account: "", rows: new Map<string, readonly ConnectionRowData[]>() };

/** Drops the rows of another account. Returns whether there was another one. */
function forgetOthers(account: string): boolean {
  if (account === last.account) return false;
  last.rows.clear();
  last.account = account;
  return true;
}

function openInMainWindow(tabId: string, route: string, title: string): void {
  SigoWebSurface.openTab(tabId, route, title).then(
    () => Window.get("main")?.focus(),
    toastFailure(`Could not open ${title}. Try again.`),
  );
}

/**
 * What each computer is signed in to, who uses it, and where a sign-in is ended
 * (`DeskConnectors.dc.html`, Decision 0218). Signing in again and reviewing a server open the dialog
 * of Bot settings over the main window.
 */
export function ConnectorsSettingsPage(props: ConnectorsSettingsPageProps) {
  const source = props.source ?? SigoConnectors;
  const openPage = props.onOpenPage ?? openInMainWindow;
  const accountId = computed(() => {
    const account = props.account?.();
    return account?.phase === "signedIn" ? account.accountId : "";
  });
  const computers = signal<readonly ConnectorsComputer[]>([]);
  const slow = signal(props.initial?.slow ?? false);
  const asking = signal<Asking | undefined>(undefined);
  const busy = signal(false);
  const problem = signal("");
  const leftover = signal<Leftover | undefined>(undefined);

  const bots = computed(() => {
    const slice = props.sidebarBots?.();
    return slice ? [...slice.activeBots, ...slice.pausedBots] : [];
  });
  const botOf = (environmentId: string) => (botId: string) =>
    bots().find((bot) => bot.botId === botId && bot.environmentId === environmentId);

  const byName = (environmentId: string) => (row: ConnectionRowData) =>
    withUsesByName(row, (botId) => botOf(environmentId)(botId)?.name);

  /** Changes only when a computer comes, goes, or is renamed, not with every ping. */
  const listed = computed<readonly ListedComputer[]>((before = []) => {
    const now = (props.computers?.().computers ?? []).map(({ environmentId, name, status }) => ({
      environmentId,
      name,
      online: status === "online",
    }));
    const same =
      now.length === before.length &&
      now.every((computer, index) => {
        const old = before[index];
        return (
          old?.environmentId === computer.environmentId &&
          old.name === computer.name &&
          old.online === computer.online
        );
      });
    return same ? before : now;
  });

  function update(environmentId: string, change: Partial<ConnectorsComputer>) {
    computers.set(
      untracked(computers).map((item) =>
        item.environmentId === environmentId ? Object.assign({}, item, change) : item,
      ),
    );
  }

  /** The newest read of a computer wins. */
  const reads = new Map<string, number>();
  async function read(environmentId: string) {
    const turn = (reads.get(environmentId) ?? 0) + 1;
    reads.set(environmentId, turn);
    const account = untracked(accountId);
    const answer = await source.list(environmentId).then(connectionRows, () => undefined);
    if (reads.get(environmentId) !== turn || account !== untracked(accountId)) return;
    if (answer) last.rows.set(environmentId, answer);
    update(environmentId, answer ? { reading: "ready", rows: answer } : { reading: "failed" });
    if (answer) begin(environmentId, answer);
  }

  const once = { begun: false };
  function begin(environmentId: string, rows: readonly ConnectionRowData[]) {
    const row = rows.find(({ id }) => id === props.initial?.asking);
    const computer = untracked(computers).find((item) => item.environmentId === environmentId);
    if (once.begun || !row || !computer) return;
    once.begun = true;
    asking.set({ computer, row });
    if (props.initial?.confirmed) void disconnect({ computer, row });
  }

  function readAll() {
    for (const { environmentId, reading } of untracked(computers))
      if (reading !== "offline") void read(environmentId);
  }

  effect(() => {
    const list = listed();
    const account = accountId();
    // Another account sees nothing of this one.
    if (forgetOthers(account)) {
      leftover.set(undefined);
      asking.set(undefined);
    }
    computers.set(
      account
        ? list.map(({ environmentId, name, online }) => ({
            environmentId,
            name,
            reading: online ? "loading" : "offline",
            rows: last.rows.get(environmentId),
          }))
        : [],
    );
    readAll();
  });

  const timer = setTimeout(() => slow.set(true), SLOW_MS);
  cleanup(() => clearTimeout(timer));

  // The dialog over the main window is gone: what it did shows here.
  const fixing = computed(
    () => props.webSurface?.().openTabs.some(({ tabId }) => tabId === FIX_TAB) ?? false,
  );
  let wasFixing = false;
  effect(() => {
    const now = fixing();
    if (wasFixing && !now) readAll();
    wasFixing = now;
  });

  function fix(computer: ConnectorsComputer, row: ConnectionRowData) {
    const { environmentId } = computer;
    const route = buildPageAddress({ kind: "connector", environmentId, connectionId: row.id });
    openPage(FIX_TAB, route, row.name);
  }

  function openBot(bot: SidebarBotItemSliceVm, connectors: "show" | "add") {
    const { environmentId, botId, name } = bot;
    openPage(
      `bot:${botId}`,
      buildPageAddress({ kind: "bot", environmentId, botId, connectors }),
      name,
    );
  }

  async function disconnect({ computer, row }: Asking) {
    const { environmentId, name } = computer;
    busy.set(true);
    problem.set("");
    try {
      const { manualRevocation: manual } = await source.disconnect(environmentId, row.id);
      leftover.set(manual ? { service: row.name, computerName: name, ...manual } : undefined);
      const rows = last.rows.get(environmentId)?.filter(({ id }) => id !== row.id) ?? [];
      last.rows.set(environmentId, rows);
      update(environmentId, { rows });
      asking.set(undefined);
    } catch {
      problem.set(
        `${name} did not answer, so ${row.name} may still be connected. Check that it is on, then try again.`,
      );
    } finally {
      busy.set(false);
    }
    void read(environmentId);
  }

  return (
    <SettingsPageFrame title="Connectors">
      <View testID="desk-settings-page-connectors" class="flex-col gap-[26px]">
        {() => leftoverNote()}
        {() => content()}
        {() => {
          const question = asking();
          return question ? (
            <DisconnectConnectorDialog
              row={byName(question.computer.environmentId)(question.row)}
              computerName={question.computer.name}
              botOf={botOf(question.computer.environmentId)}
              busy={busy}
              problem={problem}
              onConfirm={() => void disconnect(question)}
              onCancel={() => asking.set(undefined)}
            />
          ) : null;
        }}
      </View>
    </SettingsPageFrame>
  );

  function leftoverNote() {
    const left = leftover();
    if (!left) return null;
    const { url, service } = left;
    return (
      <SettingsNotice
        testID="desk-settings-connectors-leftover"
        title={`${service} is disconnected, with one thing left to do`}
        description={`The sign-in is deleted from ${left.computerName}. ${left.message}`}
      >
        <SettingsButton inset label="Dismiss" onPress={() => leftover.set(undefined)} />
        {url ? (
          <SettingsButton
            variant="fix"
            label={`Open ${service}`}
            onPress={() => void openLink(url, service)}
          />
        ) : null}
      </SettingsNotice>
    );
  }

  function content() {
    if (!accountId())
      return (
        <SettingsEmpty
          testID="desk-settings-signed-out-connectors"
          text="Sign in to connect services for your Bots"
        >
          <SettingsButton
            variant="primary"
            label="Sign in"
            onPress={() => props.onNavigateSection?.("account")}
          />
        </SettingsEmpty>
      );
    const list = computers();
    const known = list.some(({ rows }) => rows !== undefined);
    const all = (reading: ConnectorsComputer["reading"]) =>
      list.length > 0 && list.every((computer) => computer.reading === reading);
    // The account has not said yet which computers there are.
    const unlisted = list.length === 0 && props.computers?.().listed === false;
    if (unlisted || (!known && all("loading"))) return waiting();
    if (!known && all("failed"))
      return (
        <SettingsNotice
          testID="desk-settings-connectors-error"
          role="alert"
          title="The connectors could not be loaded"
          description="Check your network. Your Bots are not affected."
        >
          <SettingsButton
            testID="desk-settings-connectors-retry"
            variant="fix"
            label="Try again"
            onPress={readAll}
          />
        </SettingsNotice>
      );
    if (list.every(({ reading, rows }) => reading === "ready" && rows?.length === 0))
      return empty();
    return list.map((computer) => (
      <ConnectorsComputerSection
        computer={{ ...computer, rows: computer.rows?.map(byName(computer.environmentId)) }}
        botOf={botOf(computer.environmentId)}
        onTryAgain={() => void read(computer.environmentId)}
        onFix={(row) => fix(computer, row)}
        onDisconnect={(row) => {
          problem.set("");
          asking.set({ computer, row });
        }}
        onOpenBot={(bot) => openBot(bot, "show")}
      />
    ));
  }

  function waiting() {
    return (
      <View class="flex-col gap-[26px]">
        {() =>
          slow() ? (
            <SettingsNotice
              testID="desk-settings-connectors-slow"
              title="Still waiting for your computers"
              description="Sign-ins are kept on them, so Sigo has to ask each one."
            >
              <SettingsButton variant="fix" label="Try again" onPress={readAll} />
            </SettingsNotice>
          ) : null
        }
        <SettingsLoading testID="desk-settings-connectors-loading" label="Loading connectors" />
      </View>
    );
  }

  /** Nothing is added here: a sign-in begins with the Bot that needs it. */
  function empty() {
    const choices = bots();
    const places = new Map(computers().map(({ environmentId, name }) => [environmentId, name]));
    const next = choices.length > 0 ? "Which Bot needs one first?" : "Create a Bot first.";
    return (
      <View testID="desk-settings-connectors-empty" class="flex-col gap-[26px]">
        <View class="flex-col">
          <Text role="header" class="text-[15px] leading-[20px] font-semibold text-fg">
            No connectors yet
          </Text>
          <Text class="mt-1 text-(--text-body) leading-[18px] text-fg-muted">
            {`With one, a Bot can read and change things in services like GitHub and Linear. ${next}`}
          </Text>
        </View>
        <View class="flex-col">
          {choices.map((bot) => (
            <SettingsRow
              testID={`desk-settings-connectors-bot-${bot.botId}`}
              mark={<BotMark seed={bot.avatarSeed} tone={bot.avatarTone} />}
              title={bot.name}
              value={places.get(bot.environmentId)}
              chevron="page"
              onPress={() => openBot(bot, "add")}
            />
          ))}
        </View>
      </View>
    );
  }
}
