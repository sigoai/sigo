import {
  WORKSPACE_ERROR_CODES,
  type InvitationCreateItem,
  type Workspace,
  type WorkspaceInviteRole,
  type WorkspaceMember,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useCheckInvitations,
  useCreateInvitations,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { X } from "lucide-react";
import { useState, type ClipboardEvent, type KeyboardEvent } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "../../ui/index.ts";
import {
  appendEmailChips,
  applyQuotaToEmailChips,
  classifyEmailChip,
  emailChipAriaLabel,
  emailChipLabel,
  isInviteRole,
  isSendableEmailChip,
  type EmailChip,
} from "./workspace-invitations.ts";

// `Invite people` dialog opened from Workspace settings > Members (decision 0105, DeskWorkspaceShare invite row, SIGO-583).
// Email chip input (paste splits commas/workspaces/newlines), role select (Member / Guest), and disclosure line.

function inviteRequestErrorMessage(error: unknown): string {
  switch (workspaceErrorCode(error)) {
    case WORKSPACE_ERROR_CODES.memberLimitReached:
      return "This Workspace has reached its limit of 200 people.";
    case WORKSPACE_ERROR_CODES.ownerOnly:
      return "Only the Workspace Owner can invite people right now.";
    case WORKSPACE_ERROR_CODES.guestReadOnly:
      return "Guests can view, comment, and review, but can't invite people.";
    default:
      return "Could not send invitations. Try again.";
  }
}

export function WorkspaceInviteDialog({
  api,
  workspace,
  members,
  open,
  onOpenChange,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  members: readonly WorkspaceMember[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const createInvitations = useCreateInvitations(api);
  const checkInvitations = useCheckInvitations(api);
  const [chips, setChips] = useState<EmailChip[]>([]);
  const [quotaEmails, setQuotaEmails] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState("");
  const [role, setRole] = useState<WorkspaceInviteRole>("member");
  const [issues, setIssues] = useState<readonly InvitationCreateItem[]>([]);
  const [submitError, setSubmitError] = useState<string | undefined>(undefined);

  function checkQuotaForChips(chipsToCheck: readonly EmailChip[], inviteRole: WorkspaceInviteRole) {
    if (inviteRole !== "member") return;
    const emails = chipsToCheck.filter(isSendableEmailChip).map((chip) => chip.normalized);
    if (emails.length === 0) return;
    checkInvitations.mutate(
      { id: workspace.id, emails, role: "member" },
      {
        onSuccess: ({ results }) => {
          setQuotaEmails((prev) => {
            const next = new Set(prev);
            for (const item of results) {
              const key = item.email.toLocaleLowerCase();
              if (item.needsUpgrade) next.add(key);
              else next.delete(key);
            }
            return next;
          });
        },
      },
    );
  }

  function reset() {
    setChips([]);
    setQuotaEmails(new Set());
    setDraft("");
    setRole("member");
    setIssues([]);
    setSubmitError(undefined);
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    onOpenChange(next);
  }

  function commitDraft(raw: string) {
    const next = appendEmailChips(chips, raw, members);
    setChips(next);
    setDraft("");
    setIssues([]);
    setSubmitError(undefined);
    checkQuotaForChips(next, role);
    return next;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === "," || event.key === " ") {
      if (draft.trim().length > 0) {
        event.preventDefault();
        commitDraft(draft);
      } else if (event.key === "Enter" && validEmails.length > 0) {
        event.preventDefault();
        submit(chips);
      }
      return;
    }
    if (event.key === "Backspace" && draft.length === 0 && chips.length > 0) {
      setChips((prev) => prev.slice(0, -1));
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text");
    if (!/[\s,;]+/.test(pasted)) return;
    event.preventDefault();
    commitDraft(`${draft} ${pasted}`);
  }

  function removeChip(normalized: string) {
    setChips((prev) => prev.filter((chip) => chip.normalized !== normalized));
  }

  const displayChips = applyQuotaToEmailChips(chips, quotaEmails, role);
  const quotaChips = role === "member" ? displayChips.filter((chip) => chip.kind === "quota") : [];
  const draftChip = draft.trim().length > 0 ? classifyEmailChip(draft, members) : undefined;
  const candidateChips =
    draftChip && !displayChips.some((chip) => chip.normalized === draftChip.normalized)
      ? [...displayChips, draftChip]
      : displayChips;
  const validEmails = candidateChips.filter(isSendableEmailChip).map((chip) => chip.normalized);

  function submit(chipsToSend: readonly EmailChip[]) {
    const emails = chipsToSend.filter(isSendableEmailChip).map((chip) => chip.normalized);
    if (emails.length === 0) return;

    setSubmitError(undefined);
    setIssues([]);
    createInvitations.mutate(
      { id: workspace.id, emails, role },
      {
        onSuccess: ({ results }) => {
          const sentCount = results.filter((item) => item.status === "sent").length;
          if (sentCount > 0) {
            toast.success(sentCount === 1 ? "Invited 1 person" : `Invited ${sentCount} people`);
          }
          const problems = results.filter((item) => item.status !== "sent");
          if (problems.length === 0) {
            handleOpenChange(false);
            return;
          }
          setIssues(problems);
          const sentSet = new Set(
            results
              .filter((item) => item.status === "sent")
              .map((item) => item.email.toLowerCase()),
          );
          setChips((prev) => prev.filter((chip) => !sentSet.has(chip.normalized)));
        },
        onError: (error) => {
          setSubmitError(inviteRequestErrorMessage(error));
        },
      },
    );
  }

  const failedEmails = issues.filter((item) => item.status === "failed").map((item) => item.email);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-slot="workspace-invite-dialog"
        aria-describedby={undefined}
        className="flex flex-col gap-3 rounded-panel border-0 bg-surface-popover p-4 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay sm:max-w-110"
      >
        <DialogTitle className="m-0 text-body-lg font-semibold text-fg-on-popover">
          Invite to {workspace.name}
        </DialogTitle>

        <div className="flex items-start gap-1.5">
          <div
            role="group"
            aria-label="Emails to invite"
            className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1 rounded-inner bg-surface-card px-1.5 py-1 ring-1 ring-line-input ring-inset focus-within:ring-line-focus"
          >
            {displayChips.map((chip) => {
              const label = emailChipLabel(chip, workspace.name);
              return (
                <span
                  key={chip.normalized}
                  aria-label={emailChipAriaLabel(chip, workspace.name)}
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
                  <span>{label}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${label}`}
                    onClick={() => removeChip(chip.normalized)}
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
              onChange={(event) => {
                setDraft(event.target.value);
                setSubmitError(undefined);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onBlur={() => {
                if (draft.trim().length > 0) commitDraft(draft);
              }}
              className="h-5.5 min-w-16 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-subtle"
            />
          </div>

          <Select
            value={role}
            onValueChange={(next) => {
              if (isInviteRole(next)) {
                setRole(next);
                checkQuotaForChips(chips, next);
              }
            }}
          >
            <SelectTrigger
              aria-label="Role"
              size="sm"
              className="h-8 w-25 flex-none rounded-inner border-0 bg-fill-regular px-2.5 text-body text-fg-on-popover shadow-none"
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
            loading={createInvitations.isPending}
            disabled={validEmails.length === 0}
            className="h-8 flex-none rounded-capsule px-3.5 font-semibold"
            onClick={() => {
              const committed = draft.trim().length > 0 ? commitDraft(draft) : chips;
              submit(committed);
            }}
          >
            Invite
          </Button>
        </div>

        {quotaChips.length > 0 && (
          <div className="flex flex-col gap-1 text-label">
            {quotaChips.map((chip) => (
              <p key={chip.normalized} className="m-0 flex items-center gap-1.5 text-fg-muted">
                <span
                  aria-hidden="true"
                  className="size-1.5 flex-none rounded-capsule bg-status-attention"
                />
                <span className="min-w-0 flex-1">
                  {chip.raw} needs to upgrade to join as a Member
                </span>
                <button
                  type="button"
                  onClick={() => setRole("guest")}
                  className="flex-none cursor-pointer border-0 bg-transparent p-0 text-label font-medium text-accent underline underline-offset-2"
                >
                  Invite as Guest instead
                </button>
              </p>
            ))}
          </div>
        )}

        <p className="m-0 text-label text-fg-subtle">
          People you invite can see every Task, Document, Design, and published evidence here,
          including what already exists.
        </p>

        {submitError && (
          <Alert variant="destructive">
            <AlertDescription>{submitError}</AlertDescription>
          </Alert>
        )}

        {issues.length > 0 && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-col gap-1.5">
              {issues.map((item) => (
                <span key={`${item.email}-${item.status}`}>
                  {item.status === "alreadyMember" &&
                    `${item.email} is already in ${workspace.name}.`}
                  {item.status === "invalidEmail" && `${item.email} is not a valid email address.`}
                  {item.status === "rateLimited" &&
                    `Daily invitation limit reached (50 per day); ${item.email} was not sent.`}
                  {item.status === "failed" &&
                    `Could not deliver invitation email to ${item.email}.`}
                </span>
              ))}
              {failedEmails.length > 0 && (
                <div>
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    className="h-7 rounded-capsule px-3 font-medium"
                    disabled={createInvitations.isPending}
                    onClick={() =>
                      submit(
                        failedEmails.map((email) => ({
                          raw: email,
                          normalized: email.toLowerCase(),
                          kind: "valid" as const,
                        })),
                      )
                    }
                  >
                    Retry
                  </Button>
                </div>
              )}
            </AlertDescription>
          </Alert>
        )}
      </DialogContent>
    </Dialog>
  );
}
