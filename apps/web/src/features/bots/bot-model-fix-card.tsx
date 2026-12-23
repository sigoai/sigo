import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  byokProviderIdSchema,
  getModelProvider,
  getModelProviderLabel,
} from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  botComputerName,
  readinessFixCopy,
  readinessLabel,
  readinessTone,
  type ReadinessFixAction,
  type ReadinessFixCopy,
} from "@sigo/model-access/headless";
import { Copy, Sparkle } from "lucide-react";

import { Button, buttonVariants, toast } from "../../ui/index.ts";
import { cn } from "../../ui/lib/utils.ts";
import { useModelAccessOverview } from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";

/**
 * Model readiness after the Bot's name in the header (decision 0122): quiet while `Ready`, one
 * dot and the readiness name otherwise.
 */
export function BotReadinessStatus({ readiness }: { readonly readiness: BotModelReadiness }) {
  if (readiness.state === "ready") return null;
  return (
    <span
      role="status"
      data-slot="bot-header-readiness"
      data-state={readiness.state}
      className="inline-flex items-center gap-1.25 text-label font-medium text-fg-muted"
    >
      <span
        aria-hidden="true"
        className={cn(
          "box-border size-1.75 flex-none rounded-capsule",
          READINESS_DOT_CLASSES[readinessTone(readiness.state)],
        )}
      />
      {readinessLabel(readiness)}
    </span>
  );
}

/**
 * Fix card in the composer position while the Bot model is not `Ready` (DeskBotChat
 * `model=noModel / notFound / signIn / limitReached / keyRejected`, decision 0122).
 */
export function BotModelFixCard({
  copy,
  onAction,
  onCopyCommand,
  busyAction,
}: {
  readonly copy: ReadinessFixCopy;
  readonly onAction: (action: ReadinessFixAction) => void;
  readonly onCopyCommand: (command: string) => void;
  /** An action still in flight; a second click would repeat it (a second sign-in terminal). */
  readonly busyAction?: ReadinessFixAction["kind"] | undefined;
}) {
  return (
    <section
      role="status"
      aria-label={copy.title}
      data-slot="bot-model-fix-card"
      className="flex flex-col gap-3 rounded-card bg-surface-popover px-4.5 py-4 shadow-rest ring-1 ring-line-hair"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="grid size-8 flex-none place-items-center rounded-capsule bg-fill-regular text-fg-muted"
        >
          <Sparkle className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body font-semibold text-fg">{copy.title}</span>
          <span className="text-label text-fg-muted">{copy.body}</span>
        </span>
      </div>
      {copy.command !== undefined && (
        <div className="ml-11 flex h-8 items-center gap-2 rounded-inner bg-surface-terminal pr-1 pl-3 font-mono text-caption text-fg-terminal">
          <span className="min-w-0 flex-1 truncate">{copy.command}</span>
          <button
            type="button"
            aria-label="Copy command"
            onClick={() => {
              if (copy.command !== undefined) onCopyCommand(copy.command);
            }}
            className="grid size-6.5 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-terminal outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <Copy aria-hidden="true" className="size-3.25" />
          </button>
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        {copy.note !== undefined && (
          <span className="flex-1 pl-11 text-caption text-fg-subtle">{copy.note}</span>
        )}
        {copy.actions.map((action) =>
          action.href !== undefined ? (
            <a
              key={action.label}
              href={action.href}
              target="_blank"
              rel="noopener noreferrer"
              data-slot={`bot-model-fix-${action.kind}`}
              className={cn(
                buttonVariants({
                  size: "small",
                  variant: action.primary ? "primary" : "secondary",
                }),
                "no-underline",
              )}
            >
              {action.label}
            </a>
          ) : (
            <Button
              key={action.label}
              type="button"
              size="small"
              variant={action.primary ? "primary" : "secondary"}
              data-slot={`bot-model-fix-${action.kind}`}
              disabled={action.kind === busyAction}
              onClick={() => onAction(action)}
            >
              {action.label}
            </Button>
          ),
        )}
      </div>
    </section>
  );
}

function copyCommand(command: string, message: string): void {
  void navigator.clipboard?.writeText(command).catch(() => undefined);
  toast(message);
}

/**
 * The Bot's fix card, with its actions wired: `Choose another model`, `Open model settings`, and
 * `Replace key` open Bot settings; `Install guide` opens the vendor page; `Sign in` opens a terminal
 * on the Bot's computer that runs the agent's own login command.
 */
export function BotModelFix({
  environmentId,
  botId,
  botName,
  runtime,
  readiness,
  onOpenModelSettings,
  onReplaceKey,
}: {
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly runtime: "local" | "cloud";
  readonly readiness: BotModelReadiness;
  readonly onOpenModelSettings: () => void;
  /** Optional direct replace-key callback (falls back to opening Bot model settings). */
  readonly onReplaceKey?: ((credentialId: string) => void) | undefined;
}) {
  const signIn = useCodingPlanSignIn(environmentId);
  const needsCredential =
    readiness.state === "credential_rejected" || readiness.fix?.kind === "add_credit";
  const overview = useModelAccessOverview(environmentId, botId, needsCredential);
  const credential = overview.data?.credentials.find(
    (candidate) => candidate.id === readiness.credentialId,
  );
  const provider = byokProviderIdSchema.safeParse(credential?.provider);
  const providerName = provider.success
    ? getModelProviderLabel(provider.data)
    : readiness.fix?.kind === "add_credit"
      ? readiness.fix.providerName
      : undefined;
  const resolvedBillingUrl =
    readiness.fix?.kind === "add_credit"
      ? (readiness.fix.billingUrl ??
        (provider.success ? getModelProvider(provider.data).usageUrl : undefined))
      : undefined;
  const effectiveReadiness: BotModelReadiness =
    readiness.fix?.kind === "add_credit" &&
    readiness.fix.billingUrl === undefined &&
    resolvedBillingUrl !== undefined
      ? { ...readiness, fix: { ...readiness.fix, billingUrl: resolvedBillingUrl } }
      : readiness;
  const copy = readinessFixCopy(effectiveReadiness, {
    botName,
    computerName: botComputerName(runtime),
    providerName,
  });
  if (!copy) return null;
  const fix = effectiveReadiness.fix;
  return (
    <BotModelFixCard
      copy={copy}
      busyAction={signIn.pending ? "sign_in" : undefined}
      onCopyCommand={(command) => copyCommand(command, copy.copiedNotice ?? "Copied.")}
      onAction={(action) => {
        if (action.kind === "install_guide" && fix?.kind === "install") {
          window.open(fix.guideUrl, "_blank", "noopener,noreferrer");
        } else if (action.kind === "sign_in" && fix?.kind === "sign_in") {
          signIn.start(fix.codingPlan);
        } else if (action.kind === "replace_key" && onReplaceKey && readiness.credentialId) {
          onReplaceKey(readiness.credentialId);
        } else {
          onOpenModelSettings();
        }
      }}
    />
  );
}
