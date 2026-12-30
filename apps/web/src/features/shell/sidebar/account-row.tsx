import { Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, FolderKanban, LogOut, Settings } from "lucide-react";

import {
  Alert,
  AlertDescription,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";
import { AccountAvatar } from "../../account/account-chrome.tsx";
import { signedOutState, useBrowserAccountSession } from "../../account/account-session.ts";
import { useSignOut } from "../../account/sign-out.ts";
import { useExplainerAccess } from "../../explainers/explainer-availability.ts";
import { explainerLink } from "../../explainers/explainer-links.ts";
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
  inFront: "workspaces" | "explainers" | undefined;
}) {
  const navigate = useNavigate();
  const settings = useSettingsLink();
  const explainers = useExplainerAccess();
  const user = useBrowserAccountSession(service).data?.user;
  const leave = useSignOut(service, (unreached) =>
    navigate({ to: "/login", state: signedOutState(unreached) }),
  );
  const { waiting = [] } = useAccountWorkspaceInbox();
  // Mentions and assignments wait for the person. What is only new never gets a dot (decision 0215).
  const workspaces = waiting.length > 0 ? "Workspaces, someone waits for you" : "Workspaces";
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
          <DropdownMenuContent side="top" align="start">
            <DropdownMenuItem asChild>
              <Link {...settings} className="no-underline!">
                <Settings aria-hidden="true" />
                Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={leave.isPending} onSelect={() => leave.mutate()}>
              <LogOut aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {explainers.enabled && (
          <Link
            {...explainerLink()}
            aria-label="Explainers"
            title="Explainers"
            activeOptions={ownPageOnly}
            aria-current={inFront === "explainers" ? "page" : undefined}
            className={iconButtonClass}
          >
            <BookOpen aria-hidden="true" className="size-4" />
          </Link>
        )}
        <Link
          {...workspacesLink()}
          aria-label={workspaces}
          title={workspaces}
          activeOptions={ownPageOnly}
          aria-current={inFront === "workspaces" ? "page" : undefined}
          className={cn(iconButtonClass, "relative")}
        >
          <FolderKanban aria-hidden="true" className="size-4" />
          {waiting.length > 0 && (
            <span
              aria-hidden="true"
              data-slot="workspaces-needs-you"
              className="absolute top-1 right-1 size-1.5 rounded-capsule bg-status-attention"
            />
          )}
        </Link>
      </div>
    </footer>
  );
}
