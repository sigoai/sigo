import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut, Settings } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "../../../ui/index.ts";
import { AccountAvatar } from "../../account/account-chrome.tsx";
import { signedOutState, useBrowserAccountSession } from "../../account/account-session.ts";
import { useSignOut } from "../../account/sign-out.ts";
import { useSettingsLink } from "../../settings/use-settings-link.ts";
import { navigationItemClass } from "./navigation-item.ts";

/** The account at the foot of the navigation, with Settings in its menu. */
export function AccountMenu({ service }: { service: URL }) {
  const navigate = useNavigate();
  const settings = useSettingsLink();
  const user = useBrowserAccountSession(service).data?.user;
  const leave = useSignOut(service, (unreached) =>
    navigate({ to: "/login", state: signedOutState(unreached) }),
  );
  const name = user?.name ?? "Account";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot="account-menu"
          aria-label={`Account: ${name}`}
          title={name}
          className={navigationItemClass}
        >
          <span className="grid *:size-7">
            <AccountAvatar name={name} image={user?.image} size="sm" />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end">
        <DropdownMenuItem asChild>
          <Link {...settings} className="no-underline!">
            <Settings aria-hidden="true" />
            Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={leave.isPending}
          onSelect={() =>
            leave.mutate(undefined, {
              onError: () => toast.error("Failed to sign out. Please try again."),
            })
          }
        >
          <LogOut aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
