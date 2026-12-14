import {
  WORKSPACE_ERROR_CODES,
  type InviteLinkExpiry,
  type WorkspaceInviteLink,
  type WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";
import { ChevronDown, Ellipsis } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  cn,
} from "../../ui/index.ts";
import { pageOriginOr } from "../account/page-location.ts";
import { isInviteRole } from "./workspace-invitations.ts";
import { ROLE_LABEL } from "./workspace-members.ts";

export const COPIED_FEEDBACK_MS = 2000;

export const INVITE_LINK_EXPIRY_ITEMS = [
  { value: "never", label: "Never" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const satisfies readonly { readonly value: InviteLinkExpiry; readonly label: string }[];

const EXPIRY_LABEL: Record<InviteLinkExpiry, string> = {
  never: "Never",
  "1d": "1 day",
  "7d": "7 days",
  "30d": "30 days",
};

function isInviteExpiry(value: string): value is InviteLinkExpiry {
  return value === "never" || value === "1d" || value === "7d" || value === "30d";
}

/** Human-readable expiry suffix for the Members settings Invite link row (board DeskWorkspaceMembers). */
export function inviteLinkExpirySummary(
  expires: InviteLinkExpiry,
  expiresAt: number | null,
  now: number,
): string {
  if (expires === "never" || expiresAt === null) return "Never expires";
  if (expiresAt > now) {
    const hours = Math.max(1, Math.ceil((expiresAt - now) / (60 * 60 * 1000)));
    if (hours < 24) return `Expires in ${hours} ${hours === 1 ? "hour" : "hours"}`;
    const days = Math.ceil(hours / 24);
    return `Expires in ${days} ${days === 1 ? "day" : "days"}`;
  }
  return `Expires in ${EXPIRY_LABEL[expires]}`;
}

export function inviteLinkFailureMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.ownerOnly:
    case WORKSPACE_ERROR_CODES.guestReadOnly:
      return "Only the Workspace Owner can manage the invite link.";
    case WORKSPACE_ERROR_CODES.inviteLinkInvalid:
      return "This invite link is no longer active.";
    case WORKSPACE_ERROR_CODES.notFound:
      return "This Workspace no longer exists.";
    default:
      return "Could not update the invite link. Try again.";
  }
}

export function buildShareableInviteUrl(
  link: Extract<WorkspaceInviteLink, { enabled: true }>,
  apiOrigin: string,
): string | undefined {
  if (link.url) return link.url;
  if (!link.token) return undefined;
  const base = pageOriginOr(apiOrigin);
  const url = new URL(`/join/${encodeURIComponent(link.token)}`, base);
  url.searchParams.set("service", apiOrigin);
  return url.href;
}

export interface WorkspaceInviteLinkPresentationalProps {
  readonly enabled: boolean;
  readonly role: WorkspaceInviteRole;
  readonly expires: InviteLinkExpiry;
  readonly expiresAt?: number | null;
  readonly now?: number;
  readonly busy?: boolean;
  readonly copied?: boolean;
  readonly error?: string;
  readonly onToggle: (enabled: boolean) => void;
  readonly onChangeRole: (role: WorkspaceInviteRole) => void;
  readonly onChangeExpiry: (expires: InviteLinkExpiry) => void;
  readonly onCopyLink: () => void;
  readonly onRequestReset: () => void;
}

export function InviteLinkRoleDropdown({
  role,
  busy,
  variant,
  onChangeRole,
}: {
  readonly role: WorkspaceInviteRole;
  readonly busy: boolean;
  readonly variant: "popover" | "settings";
  readonly onChangeRole: (role: WorkspaceInviteRole) => void;
}) {
  const roleLabel = ROLE_LABEL[role];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={busy}
          aria-label={`Invite link role: ${roleLabel}`}
          className={cn(
            "inline-flex flex-none cursor-pointer items-center gap-0.5 rounded-inner border-0 text-label font-medium outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60",
            variant === "popover"
              ? "h-5.5 bg-transparent px-1 text-accent hover:bg-fill-regular"
              : "h-5 bg-fill-regular px-1.5 text-fg hover:bg-fill-strong",
          )}
        >
          <span>{roleLabel}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn("size-2.5 flex-none", variant === "settings" && "text-fg-subtle")}
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" aria-label="Invite link role" className="w-36">
        <DropdownMenuRadioGroup
          value={role}
          onValueChange={(next) => {
            if (isInviteRole(next) && next !== role) onChangeRole(next);
          }}
        >
          <DropdownMenuRadioItem value="member">Member</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="guest">Guest</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function InviteLinkOptionsMenu({
  expires,
  busy,
  variant,
  onChangeExpiry,
  onRequestReset,
}: {
  readonly expires: InviteLinkExpiry;
  readonly busy: boolean;
  readonly variant: "popover" | "settings";
  readonly onChangeExpiry: (expires: InviteLinkExpiry) => void;
  readonly onRequestReset: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={busy}
          aria-label="Invite link options"
          className={cn(
            "grid flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60 data-[state=open]:bg-fill-selected",
            variant === "popover" ? "size-7 text-fg-muted" : "size-6.5 text-fg-subtle",
          )}
        >
          <Ellipsis aria-hidden="true" className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="Invite link options" className="w-50">
        <DropdownMenuLabel className="px-2 pt-1 pb-0.5 text-label font-semibold text-fg-subtle">
          Expires
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={expires}
          onValueChange={(next) => {
            if (isInviteExpiry(next) && next !== expires) onChangeExpiry(next);
          }}
        >
          {INVITE_LINK_EXPIRY_ITEMS.map((item) => (
            <DropdownMenuRadioItem key={item.value} value={item.value}>
              {item.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onRequestReset}>Reset link…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Pure presentational Invite link footer for the topbar Share popover (board DeskWorkspaceShare). */
