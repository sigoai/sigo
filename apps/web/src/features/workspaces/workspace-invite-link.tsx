import {
  WORKSPACE_ERROR_CODES,
  type InviteLinkExpiry,
  type WorkspaceInviteLink,
  type WorkspaceInviteRole,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useResetWorkspaceInviteLink,
  useSetWorkspaceInviteLink,
  useWorkspaceInviteLink,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { Check, ChevronDown, Copy, Ellipsis, Link2 } from "lucide-react";
import { useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Switch,
  toast,
} from "../../ui/index.ts";
import { pageOriginOr } from "../account/page-location.ts";
import { isInviteRole } from "./workspace-invitations.ts";
import { ROLE_LABEL } from "./workspace-members.ts";

// Reusable Workspace Invite link controls shared by the topbar Share popover (board DeskWorkspaceShare states `owner`/`linkOn`)
// and Workspace settings > Members > Invitations (board DeskWorkspaceMembers state `owner`), ADR-0052 & decision 0105.

const COPIED_FEEDBACK_MS = 2000;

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

function inviteLinkFailureMessage(error: unknown): string {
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

function buildShareableInviteUrl(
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

function InviteLinkRoleDropdown({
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

function InviteLinkOptionsMenu({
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
export function WorkspaceInviteLinkFooter({
  enabled,
  role,
  expires,
  busy = false,
  copied = false,
  error,
  onToggle,
  onChangeRole,
  onChangeExpiry,
  onCopyLink,
  onRequestReset,
}: WorkspaceInviteLinkPresentationalProps) {
  return (
    <div className="flex flex-col gap-1.5 px-4 py-2.5">
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className="grid size-6 flex-none place-items-center rounded-capsule bg-fill-regular text-fg-muted"
        >
          <Link2 className="size-3.5" strokeWidth={1.6} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-4">
          <span className="font-medium">Invite link</span>
          {!enabled && <span className="text-label text-fg-subtle">Off</span>}
        </span>
        <Switch
          size="sm"
          aria-label="Invite link"
          checked={enabled}
          disabled={busy}
          onCheckedChange={onToggle}
        />
      </div>

      {enabled && (
        <div className="flex items-center gap-1.5 pl-8.5">
          <span className="flex min-w-0 flex-1 items-center gap-0.5 text-label whitespace-nowrap text-fg-muted">
            <span>Anyone with the link joins as</span>
            <InviteLinkRoleDropdown
              role={role}
              busy={busy}
              variant="popover"
              onChangeRole={onChangeRole}
            />
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={onCopyLink}
            className="inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular px-2.5 text-label font-medium text-fg-on-popover outline-none hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
          >
            {copied ? (
              <Check aria-hidden="true" className="size-3" strokeWidth={2} />
            ) : (
              <Copy aria-hidden="true" className="size-3" strokeWidth={1.6} />
            )}
            <span>{copied ? "Copied" : "Copy link"}</span>
          </button>
          <InviteLinkOptionsMenu
            expires={expires}
            busy={busy}
            variant="popover"
            onChangeExpiry={onChangeExpiry}
            onRequestReset={onRequestReset}
          />
        </div>
      )}

      {error && (
        <p role="alert" className="m-0 pl-8.5 text-label text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** Pure presentational Invite link row for Workspace settings > Members > Invitations (board DeskWorkspaceMembers). */
export function WorkspaceInviteLinkSettingsRow({
  enabled,
  role,
  expires,
  expiresAt = null,
  now = 0,
  busy = false,
  copied = false,
  error,
  onToggle,
  onChangeRole,
  onChangeExpiry,
  onCopyLink,
  onRequestReset,
}: WorkspaceInviteLinkPresentationalProps) {
  return (
    <div className="flex flex-col border-t border-line-hair">
      <div className="flex min-h-14 items-center gap-3 py-2.5">
        <Link2 aria-hidden="true" className="size-4 flex-none text-fg-muted" strokeWidth={1.6} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body font-medium text-fg">Invite link</span>
          {enabled ? (
            <span className="flex flex-wrap items-center gap-1 text-label text-fg-subtle">
              <span>Anyone with the link joins as a</span>
              <InviteLinkRoleDropdown
                role={role}
                busy={busy}
                variant="settings"
                onChangeRole={onChangeRole}
              />
              <span>· {inviteLinkExpirySummary(expires, expiresAt, now)}</span>
            </span>
          ) : (
            <span className="text-label text-fg-subtle">Off</span>
          )}
        </span>
        {enabled && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={onCopyLink}
              className="inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular px-3 text-label font-medium text-fg outline-none hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60"
            >
              {copied ? (
                <Check aria-hidden="true" className="size-3" strokeWidth={2} />
              ) : (
                <Copy aria-hidden="true" className="size-3" strokeWidth={1.6} />
              )}
              <span>{copied ? "Copied" : "Copy link"}</span>
            </button>
            <InviteLinkOptionsMenu
              expires={expires}
              busy={busy}
              variant="settings"
              onChangeExpiry={onChangeExpiry}
              onRequestReset={onRequestReset}
            />
          </>
        )}
        <Switch
          size="md"
          aria-label="Invite link"
          checked={enabled}
          disabled={busy}
          onCheckedChange={onToggle}
        />
      </div>

      {error && (
        <p role="alert" className="m-0 pb-2 text-label text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** Stateful Owner-only Invite link manager wired to the Workspace API, clipboard, and reset confirmation dialog. */
export function WorkspaceInviteLinkControl({
  api,
  workspaceId,
  variant,
  enabled = true,
  onDialogOpenChange,
}: {
  readonly api: WorkspacesApi;
  readonly workspaceId: string;
  readonly variant: "popover" | "settings";
  readonly enabled?: boolean;
  readonly onDialogOpenChange?: (open: boolean) => void;
}) {
  const linkQuery = useWorkspaceInviteLink(api, workspaceId, { enabled });
  const setLink = useSetWorkspaceInviteLink(api);
  const resetLink = useResetWorkspaceInviteLink(api);
  const [copied, setCopied] = useState(false);
  const [resetMode, setResetMode] = useState<"manual" | "copy_unavailable" | undefined>(undefined);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  function openResetDialog(mode: "manual" | "copy_unavailable") {
    setResetMode(mode);
    onDialogOpenChange?.(true);
  }

  function closeResetDialog() {
    setResetMode(undefined);
    onDialogOpenChange?.(false);
  }

  async function copyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      toast.error("Could not copy the invite link.");
    }
  }

  const link = linkQuery.data;
  const isOn = link?.enabled === true;
  const role: WorkspaceInviteRole = isOn ? link.role : "member";
  const expires: InviteLinkExpiry = isOn ? link.expires : "never";
  const expiresAt = isOn ? link.expiresAt : null;
  const busy = linkQuery.isPending || setLink.isPending || resetLink.isPending;
  const mutationError = setLink.error ?? resetLink.error;
  const error = mutationError ? inviteLinkFailureMessage(mutationError) : undefined;

  function handleToggle(next: boolean) {
    setCopied(false);
    setLink.mutate({ id: workspaceId, enabled: next });
  }

  function handleChangeRole(nextRole: WorkspaceInviteRole) {
    setLink.mutate({ id: workspaceId, enabled: true, role: nextRole });
  }

  function handleChangeExpiry(nextExpires: InviteLinkExpiry) {
    setLink.mutate({ id: workspaceId, enabled: true, expires: nextExpires });
  }

  function handleCopyLink() {
    if (!link?.enabled) return;
    const url = buildShareableInviteUrl(link, api.origin);
    if (!url) {
      openResetDialog("copy_unavailable");
      return;
    }
    void copyUrl(url);
  }

  function handleConfirmReset() {
    const shouldCopy = resetMode === "copy_unavailable";
    resetLink.mutate(
      { id: workspaceId },
      {
        onSuccess: (updated) => {
          closeResetDialog();
          if (shouldCopy && updated.enabled) {
            const url = buildShareableInviteUrl(updated, api.origin);
            if (url) {
              void copyUrl(url);
              return;
            }
          }
          setCopied(false);
          toast.success("Invite link reset");
        },
      },
    );
  }

  const rowProps: WorkspaceInviteLinkPresentationalProps = {
    enabled: isOn,
    role,
    expires,
    expiresAt,
    now: linkQuery.dataUpdatedAt,
    busy,
    copied,
    ...(error !== undefined && { error }),
    onToggle: handleToggle,
    onChangeRole: handleChangeRole,
    onChangeExpiry: handleChangeExpiry,
    onCopyLink: handleCopyLink,
    onRequestReset: () => openResetDialog("manual"),
  };

  return (
    <>
      {variant === "popover" ? (
        <WorkspaceInviteLinkFooter {...rowProps} />
      ) : (
        <WorkspaceInviteLinkSettingsRow {...rowProps} />
      )}

      <AlertDialog
        open={resetMode !== undefined}
        onOpenChange={(next) => {
          if (!next) {
            resetLink.reset();
            closeResetDialog();
          }
        }}
      >
        <AlertDialogContent className="gap-3.5 bg-surface-card p-5 sm:max-w-105">
          <AlertDialogHeader className="gap-2">
            <AlertDialogTitle>Reset invite link?</AlertDialogTitle>
            <AlertDialogDescription>
              {resetMode === "copy_unavailable"
                ? "The current link stops working right away. For security, Sigo doesn’t store raw links after reloading—resetting creates a new link and copies it."
                : "The current link stops working right away."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button type="button" variant="secondary" disabled={resetLink.isPending}>
                Cancel
              </Button>
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              loading={resetLink.isPending}
              onClick={handleConfirmReset}
            >
              {resetMode === "copy_unavailable" ? "Reset and copy link" : "Reset link"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
