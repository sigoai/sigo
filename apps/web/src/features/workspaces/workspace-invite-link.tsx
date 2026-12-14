import { type InviteLinkExpiry, type WorkspaceInviteRole } from "@sigo/workspaces/contract";
import {
  useResetWorkspaceInviteLink,
  useSetWorkspaceInviteLink,
  useWorkspaceInviteLink,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { Check, Copy, Link2 } from "lucide-react";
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
  Switch,
  toast,
} from "../../ui/index.ts";

// Reusable Workspace Invite link controls shared by the topbar Share popover (board DeskWorkspaceShare states `owner`/`linkOn`)
// and Workspace settings > Members > Invitations (board DeskWorkspaceMembers state `owner`), ADR-0052 & decision 0105.

export {
  COPIED_FEEDBACK_MS,
  INVITE_LINK_EXPIRY_ITEMS,
  inviteLinkExpirySummary,
} from "./workspace-invite-link-controls.tsx";
import {
  buildShareableInviteUrl,
  COPIED_FEEDBACK_MS,
  inviteLinkExpirySummary,
  inviteLinkFailureMessage,
  InviteLinkOptionsMenu,
  InviteLinkRoleDropdown,
  type WorkspaceInviteLinkPresentationalProps,
} from "./workspace-invite-link-controls.tsx";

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
