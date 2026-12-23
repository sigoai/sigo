import type { WorkspaceCollaborator, WorkspaceInviteRole } from "@sigo/workspaces/contract";
import { X } from "lucide-react";
import type { ClipboardEvent, KeyboardEvent } from "react";

import {
  Button,
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../ui/index.ts";
import {
  emailChipAriaLabel,
  emailChipLabel,
  isInviteRole,
  isSendableEmailChip,
  type EmailChip,
} from "./workspace-invitations.ts";

// Invite row for the Workspace Share popover (board DeskWorkspaceShare, decision 0105, SIGO-587):
// email chip field (valid, malformed, over-quota, alreadyMember), collaborator suggestions dropdown while typing,
// role select (Member / Guest), primary Invite button, over-quota note with Guest alternative, and disclosure line.

export interface WorkspaceShareInviteRowProps {
  readonly workspaceName: string;
  readonly chips: readonly EmailChip[];
  readonly draft: string;
  readonly role: WorkspaceInviteRole;
  readonly suggestions: readonly WorkspaceCollaborator[];
  readonly activeSuggestionIndex: number;
  readonly showSuggestions: boolean;
  readonly focusedVisual?: boolean;
  readonly canSubmit: boolean;
  readonly submitting?: boolean;
  readonly submitError?: string;
  readonly onDraftChange: (value: string) => void;
  readonly onDraftFocus?: () => void;
  readonly onDraftBlur?: () => void;
  readonly onDraftKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onDraftPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  readonly onRemoveChip: (normalized: string) => void;
  readonly onPickSuggestion: (collaborator: WorkspaceCollaborator) => void;
  readonly onRoleChange: (role: WorkspaceInviteRole) => void;
  readonly onInviteAsGuest?: () => void;
  readonly onSubmit: () => void;
}

export function WorkspaceShareInviteRow({
  workspaceName,
  chips,
  draft,
  role,
  suggestions,
  activeSuggestionIndex,
  showSuggestions,
  focusedVisual = false,
  canSubmit,
  submitting = false,
  submitError,
  onDraftChange,
  onDraftFocus,
  onDraftBlur,
  onDraftKeyDown,
  onDraftPaste,
  onRemoveChip,
  onPickSuggestion,
  onRoleChange,
  onInviteAsGuest,
  onSubmit,
}: WorkspaceShareInviteRowProps) {
  const quotaChips = role === "member" ? chips.filter((chip) => chip.kind === "quota") : [];
  const hasSendable = canSubmit || chips.some(isSendableEmailChip);

  return (
    <>
      <div className="relative flex items-start gap-1.5 px-4">
        <div
          role="group"
          aria-label="Emails to invite"
          className={cn(
            "flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1 rounded-inner bg-surface-card px-1.5 py-1 ring-1 ring-inset focus-within:ring-line-focus",
            focusedVisual ? "ring-line-focus" : "ring-line-input",
          )}
        >
          {chips.map((chip) => {
            const text = emailChipLabel(chip, workspaceName);
            return (
              <span
                key={chip.normalized}
                aria-label={emailChipAriaLabel(chip, workspaceName)}
                className={cn(
                  "inline-flex h-5.5 items-center gap-1.25 rounded-capsule pr-1 pl-2 text-label",
                  (chip.kind === "valid" || chip.kind === "quota") &&
                    "bg-fill-chip text-fg-on-popover",
                  chip.kind === "malformed" &&
                    "bg-transparent text-fg-on-popover ring-1 ring-danger ring-inset",
                  chip.kind === "alreadyMember" && "bg-fill-faint text-fg-subtle",
                )}
              >
                {chip.kind === "quota" && (
                  <span
                    aria-hidden="true"
                    className="size-1.5 flex-none rounded-capsule bg-status-attention"
                  />
                )}
                <span>{text}</span>
                <button
                  type="button"
                  aria-label={`Remove ${text}`}
                  onClick={() => onRemoveChip(chip.normalized)}
                  className="grid size-3.5 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle hover:text-fg"
                >
                  <X className="size-2.5" strokeWidth={2.2} aria-hidden="true" />
                </button>
              </span>
            );
          })}
          <input
            type="text"
            aria-label="Add emails"
            placeholder={chips.length === 0 ? "Add emails…" : ""}
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            onFocus={onDraftFocus}
            onBlur={onDraftBlur}
            onKeyDown={onDraftKeyDown}
            onPaste={onDraftPaste}
            className="h-6 min-w-15 flex-1 bg-transparent text-body text-fg-on-popover outline-none placeholder:text-fg-subtle"
          />
        </div>

        <Select
          value={role}
          onValueChange={(next) => {
            if (isInviteRole(next)) onRoleChange(next);
          }}
        >
          <SelectTrigger
            aria-label={`Role: ${role === "guest" ? "Guest" : "Member"}`}
            size="sm"
            className="h-8 w-auto min-w-21 flex-none rounded-inner border-0 bg-fill-regular px-2.5 text-body text-fg-on-popover shadow-none"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="member">Member</SelectItem>
            <SelectItem value="guest">Guest</SelectItem>
          </SelectContent>
        </Select>

        <Button
          type="button"
          variant="primary"
          size="small"
          loading={submitting}
          disabled={!hasSendable || submitting}
          className="h-8 flex-none rounded-capsule px-3.5 font-semibold disabled:bg-fill-regular disabled:text-fg-disabled disabled:opacity-100"
          onClick={onSubmit}
        >
          Invite
        </Button>

        {showSuggestions && suggestions.length > 0 && (
          <div
            role="listbox"
            aria-label="Suggestions"
            className="absolute top-9 left-4 z-20 w-67.5 rounded-card bg-surface-popover p-1 shadow-overlay ring-1 ring-line-overlay"
          >
            {suggestions.map((collaborator, index) => {
              const selected = index === activeSuggestionIndex;
              return (
                <button
                  key={collaborator.accountId}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onPickSuggestion(collaborator)}
                  className={cn(
                    "flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-inner border-0 px-2 text-left text-body text-fg-on-popover outline-none",
                    selected ? "bg-fill-selected" : "bg-transparent hover:bg-fill-regular",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="grid size-6 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
                  >
                    {collaborator.name.slice(0, 1).toLocaleUpperCase() || "?"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col leading-4">
                    <span className="truncate font-medium">{collaborator.name}</span>
                    <span
                      className={cn(
                        "truncate text-label",
                        selected ? "text-fg-muted" : "text-fg-subtle",
                      )}
                    >
                      {collaborator.email}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {quotaChips.length > 0 && (
        <div className="flex flex-col gap-1 px-4 pt-2 text-label">
          {quotaChips.map((chip) => (
            <p key={chip.normalized} className="m-0 flex items-center gap-1.5 text-fg-muted">
              <span
                aria-hidden="true"
                className="size-1.5 flex-none rounded-capsule bg-status-attention"
              />
              <span className="min-w-0 flex-1">
                {chip.raw} needs to upgrade to join as a Member
              </span>
              {onInviteAsGuest && (
                <button
                  type="button"
                  onClick={onInviteAsGuest}
                  className="flex-none cursor-pointer border-0 bg-transparent p-0 text-label font-medium text-accent underline underline-offset-2"
                >
                  Invite as Guest instead
                </button>
              )}
            </p>
          ))}
        </div>
      )}

      {submitError && (
        <p role="alert" className="m-0 px-4 pt-2 text-label text-danger">
          {submitError}
        </p>
      )}

      <p className="m-0 px-4 pt-2 pb-3 text-label text-fg-subtle">
        People you invite can see every Task, Document, Design, and published evidence here,
        including what already exists.
      </p>
    </>
  );
}
