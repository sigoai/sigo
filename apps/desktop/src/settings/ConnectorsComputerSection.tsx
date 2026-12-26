import { Text, View } from "nsh";
import { Button as NshButton } from "nsh/base";
import type { SidebarBotItemSliceVm } from "sigo-native";

import {
  BotMark,
  ConnectorMark,
  openLink,
  SettingsButton,
  SettingsLoading,
  SettingsMenuButton,
  SettingsNotice,
  SettingsSection,
} from "../ui/index.ts";
import {
  type ConnectionRowData,
  connectionState,
  LEVEL_LABELS,
  STATE_LABELS,
} from "./connectors-model.ts";

/** What became of the last read of a computer. The rows may be from before. */
export type ConnectorsReading = "ready" | "loading" | "offline" | "failed";

export interface ConnectorsComputer {
  readonly environmentId: string;
  readonly name: string;
  readonly reading: ConnectorsReading;
  /** Undefined while the computer has never answered. */
  readonly rows: readonly ConnectionRowData[] | undefined;
}

export interface ConnectorsComputerSectionProps {
  readonly computer: ConnectorsComputer;
  readonly botOf: (botId: string) => SidebarBotItemSliceVm | undefined;
  readonly onTryAgain: () => void;
  /** Signs in again, or reviews a server that changed. */
  readonly onFix: (row: ConnectionRowData) => void;
  readonly onDisconnect: (row: ConnectionRowData) => void;
  readonly onOpenBot: (bot: SidebarBotItemSliceVm) => void;
}

/** One computer: what it is signed in to, and who uses it. */
export function ConnectorsComputerSection(props: ConnectorsComputerSectionProps) {
  const { name, reading, rows, environmentId } = props.computer;
  const away = reading === "offline" || reading === "failed";
  return (
    <SettingsSection testID={`desk-settings-connectors-${environmentId}`} title={name}>
      {away ? (
        <View class="pt-1 pb-1.5">
          <SettingsNotice
            testID={`desk-settings-connectors-away-${environmentId}`}
            title={reading === "offline" ? `${name} is offline` : `${name} did not answer`}
            description={
              reading === "offline"
                ? "Wake it or turn it on. Then its connectors can be changed."
                : "The sign-ins are kept there. Check that it is on, then try again."
            }
          >
            <SettingsButton
              testID={`desk-settings-connectors-retry-${environmentId}`}
              variant="fix"
              label="Try again"
              onPress={props.onTryAgain}
            />
          </SettingsNotice>
        </View>
      ) : null}
      {reading === "loading" && !rows ? <SettingsLoading label="Loading connectors" /> : null}
      {reading === "ready" && rows?.length === 0 ? (
        <Text class="py-2.5 text-(--text-body) text-fg-subtle">No connectors yet</Text>
      ) : null}
      <View class="flex-col">
        {rows?.map((row) => (
          <ConnectionItem {...props} row={row} offline={away} />
        ))}
      </View>
    </SettingsSection>
  );
}

const STATE_TONES = {
  connected: "text-fg-subtle",
  expired: "text-danger",
  unreviewed: "text-fg",
  changed: "text-fg",
  offline: "text-fg-subtle",
} as const;

function ConnectionItem(
  props: ConnectorsComputerSectionProps & {
    readonly row: ConnectionRowData;
    readonly offline: boolean;
  },
) {
  const { row, offline } = props;
  const { accessUrl } = row;
  const state = connectionState(row, offline);
  const label = STATE_LABELS[state];
  const named = row.account ? `${row.name}, ${row.account}` : row.name;
  const waits = state === "changed" || state === "unreviewed";
  const fix = waits ? "Review" : state === "expired" && row.canSignIn ? "Reconnect" : "";
  return (
    <View
      testID={`desk-settings-connection-${row.id}`}
      role="group"
      accessibilityLabel={`${named}, ${label}`}
      class="flex-row gap-3 py-2.5 border-t border-line first:border-transparent"
    >
      <View class="pt-px">
        <ConnectorMark mark={row.mark} quiet={offline} />
      </View>
      <View class="flex-1 min-w-0 flex-col">
        <View class="flex-row items-start gap-2">
          <View class="flex-1 min-w-0 flex-col">
            <Text
              class={`truncate text-(--text-body) leading-[18px] ${offline ? "text-fg-muted" : "text-fg"}`}
            >
              {row.name}
            </Text>
            <View class="flex-row gap-[3px]">
              {row.account ? (
                <Text class="shrink min-w-0 truncate text-(--text-label) leading-[16px] text-fg-subtle">
                  {row.account}
                </Text>
              ) : null}
              {row.account ? (
                <Text class="shrink-0 text-(--text-label) leading-[16px] text-fg-subtle">·</Text>
              ) : null}
              <Text class={`shrink-0 text-(--text-label) leading-[16px] ${STATE_TONES[state]}`}>
                {label}
              </Text>
            </View>
          </View>
          {fix ? (
            <View class="mt-[3px]">
              <SettingsButton
                testID={`desk-settings-connection-fix-${row.id}`}
                variant="fix"
                label={fix}
                accessibilityLabel={`${fix} ${named}`}
                onPress={() => props.onFix(row)}
              />
            </View>
          ) : null}
          {offline ? null : (
            <View class="mt-[3px]">
              <SettingsMenuButton
                testID={`desk-settings-connection-more-${row.id}`}
                menuId="desk-settings-connection"
                accessibilityLabel={`More for ${named}`}
                items={() => [
                  accessUrl !== undefined && {
                    id: "choose-repositories",
                    label: "Choose repositories…",
                    onSelect: () => void openLink(accessUrl, row.name),
                  },
                  // A new sign-in changes what is shared, unless the service has a page for that.
                  accessUrl === undefined &&
                    state === "connected" &&
                    !row.addedByUrl &&
                    row.canSignIn && {
                      id: "sign-in-again",
                      label: "Sign in again",
                      onSelect: () => props.onFix(row),
                    },
                  {
                    id: "disconnect",
                    label: "Disconnect…",
                    onSelect: () => props.onDisconnect(row),
                  },
                ]}
              />
            </View>
          )}
        </View>
        {waits ? (
          <Text class="mt-0.5 text-(--text-label) leading-[16px] text-fg-muted">
            {state === "changed"
              ? "Its tools changed. No Bot can use it until you review them."
              : "No Bot can use it until you have read its tools."}
          </Text>
        ) : null}
        <View class="mt-1.5 flex-row flex-wrap gap-x-[18px] gap-y-1">
          {row.uses.map(({ botId, level }) => (
            <BotUse
              bot={props.botOf(botId)}
              level={LEVEL_LABELS[level]}
              offline={offline}
              onOpen={props.onOpenBot}
            />
          ))}
          {row.uses.length === 0 ? (
            <Text class="text-(--text-label) leading-[16px] text-fg-subtle">No Bot uses it</Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** Its computer has said who may use a sign-in, and not yet what its Bots are called. */
export const UNKNOWN_BOT = "A Bot";

function BotUse(props: {
  readonly bot: SidebarBotItemSliceVm | undefined;
  readonly level: string;
  readonly offline: boolean;
  readonly onOpen: (bot: SidebarBotItemSliceVm) => void;
}) {
  const { bot, level } = props;
  if (!bot)
    return (
      <Text class="text-(--text-label) leading-[16px] text-fg-subtle">
        {`${UNKNOWN_BOT} ${level}`}
      </Text>
    );
  return (
    <NshButton
      testID={`desk-settings-connection-bot-${bot.botId}`}
      accessibilityLabel={`${bot.name}, ${level}`}
      class="flex-row items-center gap-1.5 rounded-(--radius-inner) cursor-default hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
      onPress={() => props.onOpen(bot)}
    >
      <BotMark seed={bot.avatarSeed} tone={props.offline ? null : bot.avatarTone} size={14} />
      <Text
        class={`text-(--text-label) leading-[16px] ${props.offline ? "text-fg-muted" : "text-fg"}`}
      >
        {bot.name}
      </Text>
      <Text class="text-(--text-label) leading-[16px] text-fg-subtle">{level}</Text>
    </NshButton>
  );
}
