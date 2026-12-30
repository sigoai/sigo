// The first page of Settings (board IOSSettings, decision 0243), and its pages about the person: `Account` and `Plan`.
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { useStore } from "@sigo/state/react";
import Constants from "expo-constants";
import { Pressable, Text, View } from "react-native";

import { useAccountDeletion } from "../account/account-deletion.tsx";
import { isOfficial } from "../account/service-choice.ts";
import { useSignInMethods } from "../account/sign-in-methods.ts";
import {
  appearancePreferenceStore,
  type AppearancePreference,
} from "../storage/preferences-storage.ts";
import { PersonMark, Skeleton } from "../ui/index.ts";
import type { NotificationPermission } from "./notification-status.ts";
import { SettingsIcon } from "./settings-icons.tsx";
import { LISTED_PAGES, PAGE_TITLE, type SettingsPage } from "./settings-page.ts";
import { Group, Message, PersonRow, Row, RowChevron, RowFrame } from "./settings-parts.tsx";
import { formatCloudTime, formatPlanName } from "./use-mobile-cloud-usage.ts";

type ShownUsage = Pick<CloudUsageSummary, "plan" | "usedSeconds" | "limitSeconds">;

function cloudTime({ usedSeconds, limitSeconds }: ShownUsage): string {
  return `${formatCloudTime(usedSeconds)} of ${formatCloudTime(limitSeconds)}`;
}

export interface SettingsAccount {
  readonly name: string;
  readonly email: string;
}

export function VersionText({ className }: { readonly className: string }) {
  const version = Constants.expoConfig?.version;
  if (!version) return null;
  return <Text className={`text-label text-fg-muted ${className}`}>{`Sigo ${version}`}</Text>;
}

/** One dot is a thirtieth of the day's time on the cloud computer. */
const DOTS = 30;

/** What the account has today. It opens the plan. */
function PlanCard({
  usage,
  failed,
  onPress,
}: {
  readonly usage: ShownUsage | null | undefined;
  readonly failed: boolean;
  readonly onPress: () => void;
}) {
  const name = usage ? formatPlanName(usage.plan) : "Plan";
  const timed = usage && usage.limitSeconds > 0 ? usage : undefined;
  const time = timed && cloudTime(timed);
  // The first dot fills with the first minute, so some use never looks like none.
  const used = timed
    ? Math.min(DOTS, Math.ceil((timed.usedSeconds / timed.limitSeconds) * DOTS))
    : 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        time
          ? `Plan, ${name}. ${time} of cloud time used today`
          : name === "Plan"
            ? name
            : `Plan, ${name}`
      }
      onPress={onPress}
      testID="settings-plan"
      className="active:opacity-60"
    >
      <Group first>
        <View className="py-[15px] pl-[18px] pr-[16px]">
          <View className="flex-row items-center gap-[8px]">
            <Text className="min-w-0 flex-1 text-title font-semibold text-fg">{name}</Text>
            <RowChevron />
          </View>
          {(timed || (!usage && !failed)) && (
            <>
              <View
                accessible={false}
                className="mb-[10px] mr-[2px] mt-[11px] h-[10px] flex-row items-center justify-between"
              >
                {Array.from({ length: DOTS }, (_, index) => (
                  <View
                    key={index}
                    className={`rounded-full ${index < used ? "size-[7px] bg-fg" : "size-[4px] bg-fill-key-active"}`}
                  />
                ))}
              </View>
              <View className="flex-row flex-wrap gap-x-[8px]">
                <Text className="grow text-body text-fg-muted">Cloud computer today</Text>
                {time && <Text className="text-body tabular-nums text-fg-muted">{time}</Text>}
              </View>
            </>
          )}
        </View>
      </Group>
    </Pressable>
  );
}

const PERMISSION: Readonly<Record<NotificationPermission, string>> = {
  allowed: "On",
  denied: "Off",
  unasked: "Off",
};
const THEME: Readonly<Record<AppearancePreference, string>> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/** Leaving the account: another one, or none. */
export interface LeaveActions {
  readonly onSwitch?: (() => void) | undefined;
  readonly onSignOut?: (() => void) | undefined;
}

function LeaveGroup({ onSwitch, onSignOut, icons }: LeaveActions & { readonly icons: boolean }) {
  if (!onSwitch && !onSignOut) return null;
  return (
    <Group>
      {onSwitch && (
        <Row
          name="Switch account…"
          {...(icons && { leading: <SettingsIcon name="switch" /> })}
          onPress={onSwitch}
          testID="settings-switch-account"
        />
      )}
      {onSignOut && (
        <Row
          name="Sign out"
          {...(icons && { leading: <SettingsIcon name="signOut" /> })}
          onPress={onSignOut}
          testID="settings-sign-out"
        />
      )}
    </Group>
  );
}

/** Who this is, what they have today, the pages, and leaving. */
export function OpenPage({
  service,
  account,
  usage,
  usageFailed,
  permission,
  onOpen,
  ...leave
}: LeaveActions & {
  readonly service: URL;
  readonly account: SettingsAccount;
  readonly usage: ShownUsage | null | undefined;
  readonly usageFailed: boolean;
  readonly permission: NotificationPermission | undefined;
  readonly onOpen: (page: SettingsPage) => void;
}) {
  const theme = useStore(appearancePreferenceStore, (value) => value);
  const values = { notifications: permission && PERMISSION[permission], appearance: THEME[theme] };
  return (
    <>
      <View className="items-center px-[60px] pb-[22px]" testID="settings-person">
        <PersonMark name={account.name} size={80} raised />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          className="pt-[13px] text-headline font-bold text-fg"
        >
          {account.name}
        </Text>
        <Text numberOfLines={1} className="pt-px text-body text-fg-muted">
          {account.email}
        </Text>
      </View>
      {/* A server of one's own has no plan. */}
      {isOfficial(service) && (
        <PlanCard usage={usage} failed={usageFailed} onPress={() => onOpen("plan")} />
      )}
      <Group>
        {(["account", ...LISTED_PAGES] as const).map((page) => (
          <Row
            key={page}
            name={PAGE_TITLE[page]}
            value={page in values ? values[page as keyof typeof values] : undefined}
            leading={<SettingsIcon name={page} />}
            more
            onPress={() => onOpen(page)}
            testID={`settings-${page}`}
          />
        ))}
      </Group>
      <LeaveGroup {...leave} icons />
      <VersionText className="px-[20px] pt-[18px] text-center" />
    </>
  );
}

/** `window`: it has no first page, so what stands there is here. */
export function AccountPage({
  service,
  account,
  usage,
  window = false,
  accountId,
  onOpen,
  onDelete,
  ...leave
}: LeaveActions & {
  readonly service: URL;
  readonly account: SettingsAccount;
  readonly usage: ShownUsage | null | undefined;
  readonly window?: boolean;
  readonly accountId?: string | undefined;
  readonly onOpen: (page: SettingsPage) => void;
  readonly onDelete?: (() => Promise<void>) | undefined;
}) {
  const official = isOfficial(service);
  return (
    <>
      <Group first>
        <PersonRow {...account} />
      </Group>
      <Group>
        {window && official && (
          <Row
            name="Plan"
            value={usage ? formatPlanName(usage.plan) : ""}
            more
            onPress={() => onOpen("plan")}
            testID="settings-plan"
          />
        )}
        {accountId && (
          <MethodsRow service={service} account={accountId} open={() => onOpen("methods")} />
        )}
        <Row
          name="Confirm computer sign-in"
          more
          onPress={() => onOpen("device")}
          testID="settings-confirm-device"
        />
        {!official && <Row name="Server" value={service.host} testID="settings-server" />}
      </Group>
      {window && <LeaveGroup {...leave} icons={false} />}
      {onDelete && (
        <Group>
          <DeleteRow service={service} name={account.name} onDelete={onDelete} />
        </Group>
      )}
    </>
  );
}

function MethodsRow({
  service,
  account,
  open,
}: {
  service: URL;
  account: string;
  open: () => void;
}) {
  const methods = useSignInMethods(service, account);
  return methods.data ? (
    <Row name="Sign-in methods" more onPress={open} testID="settings-methods" />
  ) : null;
}

function DeleteRow(props: {
  readonly service: URL;
  readonly name: string;
  readonly onDelete: () => Promise<void>;
}) {
  const deletion = useAccountDeletion(props);
  return (
    <Row
      name="Delete account…"
      under={deletion.failure}
      danger
      busy={deletion.pending}
      onPress={deletion.confirm}
      testID="settings-delete-account"
    />
  );
}

/**
 * The plan and what is used of it. The phone reads only the cloud computer's time of today: the price, the day it
 * renews and the other counts have no source here, so they are left out instead of guessed.
 */
export function PlanPage({
  usage,
  failed,
  onRetry,
  onCompare,
}: {
  readonly usage: ShownUsage | null | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly onCompare: () => void;
}) {
  if (!usage && failed)
    return (
      <Message
        title="Your plan could not be loaded"
        text="Check your network. Your plan is not affected."
        action="Try again"
        onAction={onRetry}
        testID="settings-plan-error"
      />
    );
  return (
    <>
      <Group first>
        {usage ? (
          <Row name={formatPlanName(usage.plan)} testID="settings-plan-name" />
        ) : (
          <RowFrame>
            <Skeleton className="h-[12px] w-[96px] rounded-full" />
          </RowFrame>
        )}
        <Row name="Compare plans" more onPress={onCompare} testID="settings-compare-plans" />
      </Group>
      {usage && usage.limitSeconds > 0 && (
        <Group label="Usage">
          <Row name="Cloud computer today" value={cloudTime(usage)} testID="settings-cloud-usage" />
        </Group>
      )}
    </>
  );
}
