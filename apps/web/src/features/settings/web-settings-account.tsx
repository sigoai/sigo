import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";

import {
  Alert,
  AlertDescription,
  Button,
  SettingsGroup,
  SettingsRow,
  Skeleton,
} from "../../ui/index.ts";
import {
  useAccessTokenList,
  useAccessTokensApi,
  type AccessTokensClient,
} from "../access-tokens/use-access-tokens.ts";
import { DeleteAccountMenu } from "../account/account-deletion.tsx";
import {
  signedOutState,
  useBrowserAccountEnvironments,
  useBrowserAccountSession,
} from "../account/account-session.ts";
import { isOfficial } from "../account/service-choice.ts";
import { useSignOut } from "../account/sign-out.ts";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { AccountCard } from "./account-card.tsx";
import { SettingsBody, SettingsHeader } from "./settings-header.tsx";
import { SETTINGS_SECTION_LABELS, settingsLink } from "./settings-links.ts";

function AccountLink({
  section,
  value,
}: {
  section: "methods" | "plan" | "tokens";
  value?: string | number | undefined;
}) {
  return (
    <Link
      {...settingsLink(section, true)}
      className="flex min-h-10 items-center gap-3.5 text-body text-fg! no-underline not-first:border-t not-first:border-line-hair hover:bg-fill-hover"
    >
      <span className="flex-1">{SETTINGS_SECTION_LABELS[section]}</span>
      <span className="text-fg-subtle">{value}</span>
      <ChevronRight aria-hidden="true" className="size-3.5 text-fg-subtle" />
    </Link>
  );
}

function TokensLink({ tokens }: { tokens: AccessTokensClient }) {
  const list = useAccessTokenList(tokens);
  return <AccountLink section="tokens" value={list.data?.length} />;
}

export function WebSettingsAccount({ service }: { service: URL }) {
  const account = useBrowserAccountSession(service);
  const list = useBrowserAccountEnvironments(service);
  const navigate = useNavigate();
  const leave = useSignOut(service, (unreached) =>
    navigate({ to: "/login", state: signedOutState(unreached) }),
  );
  const plan = useCloudUsage().data?.plan;
  const tokens = useAccessTokensApi();
  const user = account.data?.user;
  const name = user?.name.trim() || user?.email || "Account";
  return (
    <>
      <SettingsHeader title="Account">
        {user && (
          <DeleteAccountMenu
            service={service}
            name={name}
            environments={list.data?.environments.length}
          />
        )}
      </SettingsHeader>
      <SettingsBody>
        {account.isPending && <Skeleton className="h-10 w-full" />}
        {account.isError && (
          <SettingsRow
            role="alert"
            label="Couldn't load your account"
            description="Check your network, then try again"
          >
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => void account.refetch()}
            >
              Try again
            </Button>
          </SettingsRow>
        )}
        {user && (
          <>
            <AccountCard
              name={name}
              detail={[user.email, isOfficial(service) ? undefined : service.host]
                .filter(Boolean)
                .join(" · ")}
            >
              <Button
                type="button"
                variant="ghost"
                size="small"
                loading={leave.isPending}
                onClick={() => leave.mutate()}
              >
                Sign out
              </Button>
            </AccountCard>
            {leave.isError && (
              <Alert variant="destructive">
                <AlertDescription>Couldn't sign out. Try again</AlertDescription>
              </Alert>
            )}
            <SettingsGroup>
              <AccountLink section="methods" />
              <AccountLink section="plan" value={plan && plan[0]?.toUpperCase() + plan.slice(1)} />
              {tokens && <TokensLink tokens={tokens} />}
            </SettingsGroup>
          </>
        )}
      </SettingsBody>
    </>
  );
}
