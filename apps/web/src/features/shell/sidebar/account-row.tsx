import { Link, useNavigate } from "@tanstack/react-router";
import { Columns3, LogOut, Settings, User } from "lucide-react";

import {
  Alert,
  AlertDescription,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";
import { AccountAvatar } from "../../account/account-chrome.tsx";
import { signedOutState, useBrowserAccountSession } from "../../account/account-session.ts";
import { useSignOut } from "../../account/sign-out.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import { useSettingsLink } from "../../settings/use-settings-link.ts";
import { useAccountWorkspaceInbox } from "../../workspaces/workspace-inbox-items.tsx";
import { workspacesLink } from "../../workspaces/workspaces-links.ts";
import { iconButtonClass, ownPageOnly } from "./sidebar-row.ts";

/** The account with its menu, and the pages that belong to no computer (DeskShell board). */
export function AccountRow({
  service,
  inFront,
}: {
  service: URL;
  inFront: "workspaces" | undefined;
}) {
  const navigate = useNavigate();
  const hasPending = useAccountInbox().devices.length > 0;
  const settings = useSettingsLink(hasPending ? "devices" : undefined);
  const account = useSettingsLink("account");
  const user = useBrowserAccountSession(service).data?.user;
  const leave = useSignOut(service, (unreached) =>
    navigate({ to: "/login", state: signedOutState(unreached) }),
  );
  const { items, waiting = [] } = useAccountWorkspaceInbox();
  // Mentions and assignments wait for the person. What is only new never gets a dot (decision 0215).
  const hasWaiting = items.length + waiting.length > 0;
  const tasks = hasWaiting ? "Tasks, someone waits for you" : "Tasks";
  const name = user?.name ?? "Account";
  return (
    <footer aria-label="Account" className="m-0 flex flex-none flex-col gap-2 px-2.5 pt-2 pb-2.5">
      {leave.isError && (
        <Alert variant="destructive">
          <AlertDescription>Failed to sign out. Please try again.</AlertDescription>
        </Alert>
      )}
      <div className="flex items-center gap-0.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-slot="account-menu"
              aria-label={`Account: ${name}`}
              className="flex h-7.5 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent pr-2.5 pl-2 text-left text-body text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-hover"
            >
              <AccountAvatar name={name} image={user?.image} size="xs" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-50">
            {user?.email && (
              <DropdownMenuLabel className="truncate">{user.email}</DropdownMenuLabel>
            )}
            <DropdownMenuItem asChild>
              <Link {...account} className="no-underline!">
                <User aria-hidden="true" />
                Account
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={leave.isPending} onSelect={() => leave.mutate()}>
              <LogOut aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Link
          {...workspacesLink()}
          aria-label={tasks}
          title={tasks}
          activeOptions={ownPageOnly}
          aria-current={inFront === "workspaces" ? "page" : undefined}
          className={cn(iconButtonClass, "relative")}
        >
          <Columns3 aria-hidden="true" className="size-4" />
          {hasWaiting && (
            <span
              aria-hidden="true"
              data-slot="workspaces-needs-you"
              className="absolute top-0.5 right-0.5 size-1.75 rounded-capsule bg-status-attention"
            />
          )}
        </Link>
        <Link
          {...settings}
          aria-label="Settings"
          aria-description={hasPending ? "A device waits for you" : undefined}
          title="Settings"
          className={cn(iconButtonClass, "relative mr-0.75")}
        >
          <Settings aria-hidden="true" className="size-4" />
          {hasPending && (
            <span
              aria-hidden="true"
              data-slot="settings-needs-you"
              className="absolute top-0.5 right-0.5 size-1.75 rounded-capsule bg-status-attention"
            />
          )}
        </Link>
      </div>
    </footer>
  );
}
