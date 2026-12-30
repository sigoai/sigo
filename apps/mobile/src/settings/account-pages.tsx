// The first page of Settings, and what lies behind the person on it: `Account` and `Plan`.
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import Constants from "expo-constants";
import { Text } from "react-native";

import { useAccountDeletion } from "../account/account-deletion.tsx";
import { isOfficial } from "../account/service-choice.ts";
import { Skeleton } from "../ui/index.ts";
import { PageIcon } from "./settings-icons.tsx";
import { LISTED_PAGES, PAGE_TITLE, type SettingsPage } from "./settings-page.ts";
import { Group, Message, PersonRow, Row, RowFrame } from "./settings-parts.tsx";
import { formatCloudTime, formatPlanName } from "./use-mobile-cloud-usage.ts";

type ShownUsage = Pick<CloudUsageSummary, "plan" | "usedSeconds" | "limitSeconds">;

export interface SettingsAccount {
  readonly name: string;
  readonly email: string;
}

export function VersionText({ className }: { readonly className: string }) {
  const version = Constants.expoConfig?.version;
  if (!version) return null;
  return <Text className={`text-label text-fg-muted ${className}`}>{`Sigo ${version}`}</Text>;
}

export function OpenPage({
  account,
  onOpen,
}: {
  readonly account: SettingsAccount;
  readonly onOpen: (page: SettingsPage) => void;
}) {
  return (
    <>
      <Group first>
        <PersonRow {...account} onPress={() => onOpen("account")} />
      </Group>
      <Group>
        {LISTED_PAGES.map((page) => (
          <Row
            key={page}
            name={PAGE_TITLE[page]}
            leading={<PageIcon page={page} />}
            more
            onPress={() => onOpen(page)}
            testID={`settings-${page}`}
          />
        ))}
      </Group>
      <VersionText className="px-5 pt-[18px] text-center" />
    </>
  );
}

export function AccountPage({
  service,
  account,
  usage,
  onOpen,
  onSignOut,
  onDelete,
}: {
  readonly service: URL;
  readonly account: SettingsAccount;
  readonly usage: ShownUsage | null | undefined;
  readonly onOpen: (page: SettingsPage) => void;
  readonly onSignOut?: (() => void) | undefined;
  readonly onDelete?: (() => Promise<void>) | undefined;
}) {
  return (
    <>
      <Group first>
        <PersonRow {...account} />
      </Group>
      <Group>
        <Row
          name="Plan"
          value={usage ? formatPlanName(usage.plan) : ""}
          more
          onPress={() => onOpen("plan")}
          testID="settings-plan"
        />
        <Row
          name="Confirm computer sign-in"
          more
          onPress={() => onOpen("device")}
          testID="settings-confirm-device"
        />
        {!isOfficial(service) && (
          <Row name="Server" value={service.host} testID="settings-server" />
        )}
      </Group>
      {(onSignOut || onDelete) && (
        <Group>
          {onSignOut && <Row name="Sign out" onPress={onSignOut} testID="settings-sign-out" />}
          {onDelete && <DeleteRow service={service} name={account.name} onDelete={onDelete} />}
        </Group>
      )}
    </>
  );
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
            <Skeleton className="h-3 w-24 rounded-full" />
          </RowFrame>
        )}
        <Row name="Compare plans" more onPress={onCompare} testID="settings-compare-plans" />
      </Group>
      {usage && usage.limitSeconds > 0 && (
        <Group label="Usage">
          <Row
            name="Cloud computer today"
            value={`${formatCloudTime(usage.usedSeconds)} of ${formatCloudTime(usage.limitSeconds)}`}
            testID="settings-cloud-usage"
          />
        </Group>
      )}
    </>
  );
}
