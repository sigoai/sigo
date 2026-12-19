import type { BotSummary } from "@sigo/bots/contract";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ArrowRightLeft, Cloud, Laptop, X } from "lucide-react";
import { useState } from "react";

import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  toast,
} from "../../ui/index.ts";
import {
  useCloudUsage,
  useMigrateBotMutation,
  useProvisionCloudEnvironment,
} from "../cloud/cloud-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { botLink } from "./bot-links.ts";

export interface BotMigrationDestinationOption {
  readonly environmentId: string;
  readonly name: string;
  readonly kind: "local" | "cloud";
}

/**
 * End-to-end encrypted Local <-> Cloud Bot migration dialog (SIGO-379, ADR-0030).
 * Reachable from Bot settings, offline strip ("Move to cloud environment"), and 100% quota lock card ("Move back to local").
 * Waits for active running tasks by default, or interrupts them on explicit user confirmation while preserving tasks pending acceptance.
 */
export function BotMigrationDialog({
  open,
  onOpenChange,
  bot,
  sourceEnvironmentId,
  direction,
  destinations,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bot: BotSummary;
  sourceEnvironmentId: string;
  direction: "to_cloud" | "to_local";
  destinations?: readonly BotMigrationDestinationOption[] | undefined;
}) {
  const workbench = useEnvironmentContext();
  const navigate = useNavigate();
  const cloudUsage = useCloudUsage();
  const provisionCloud = useProvisionCloudEnvironment();
  const migrateBot = useMigrateBotMutation();

  const [selectedTargetId, setSelectedTargetId] = useState<string | undefined>(undefined);
  const [activeTasks, setActiveTasks] = useState<
    readonly { readonly id: string; readonly number: number; readonly title: string }[]
  >([]);
  const [errorText, setErrorText] = useState<string | null>(null);

  const builtInDestinations: BotMigrationDestinationOption[] = [];
  if (destinations && destinations.length > 0) {
    builtInDestinations.push(...destinations);
  } else if (direction === "to_local") {
    if (workbench.localEnvironmentId && workbench.localEnvironmentId !== sourceEnvironmentId) {
      builtInDestinations.push({
        environmentId: workbench.localEnvironmentId,
        name: "This computer",
        kind: "local",
      });
    }
  } else {
    for (const env of cloudUsage.data?.environments ?? []) {
      if (env.environmentId !== sourceEnvironmentId) {
        builtInDestinations.push({
          environmentId: env.environmentId,
          name: env.name,
          kind: "cloud",
        });
      }
    }
  }

  const effectiveTargetId =
    selectedTargetId && builtInDestinations.some((d) => d.environmentId === selectedTargetId)
      ? selectedTargetId
      : builtInDestinations[0]?.environmentId;
  const needsAutoProvision = direction === "to_cloud" && builtInDestinations.length === 0;
  const cloudQuotaBlocked =
    direction === "to_cloud" &&
    Boolean(cloudUsage.data && (cloudUsage.data.plan === "free" || cloudUsage.data.exhausted));
  const cloudBlockedReason =
    cloudUsage.data?.plan === "free"
      ? "Cloud computer is not included on Free. Upgrade to Pro or Max to move Bots to the cloud."
      : "Today's cloud computer time is used up. It resets tomorrow.";
  const busy = migrateBot.isPending || provisionCloud.isPending;

  async function runMigration(interruptActiveTasks: boolean) {
    setErrorText(null);
    try {
      let targetId = effectiveTargetId;
      if (!targetId && needsAutoProvision) {
        const provisioned = await provisionCloud.mutateAsync({ name: "Cloud environment" });
        targetId = provisioned.environmentId;
      }
      if (!targetId) {
        setErrorText(
          direction === "to_local"
            ? "No online local computer is available for this move."
            : "No cloud environment is available. Sign in to provision one.",
        );
        return;
      }

      const result = await migrateBot.mutateAsync({
        sourceEnvironmentId,
        targetEnvironmentId: targetId,
        targetRuntime: direction === "to_cloud" ? "cloud" : "local",
        botId: bot.id,
        interruptActiveTasks,
      });

      if (result.status === "requires_confirmation") {
        setActiveTasks(result.activeTasks);
        return;
      }

      setActiveTasks([]);
      onOpenChange(false);
      toast.success(
        result.repointedWebhookCount > 0
          ? `Moved ${bot.name} and updated ${result.repointedWebhookCount} webhook ${result.repointedWebhookCount === 1 ? "route" : "routes"} without changing URLs.`
          : `Moved ${bot.name} successfully.`,
      );
      void navigate(botLink(result.targetEnvironmentId, result.bot.id));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not move Bot. Please try again.";
      setErrorText(message);
    }
  }

  const title =
    direction === "to_cloud"
      ? `Move ${bot.name} to cloud environment`
      : `Move ${bot.name} back to local`;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setActiveTasks([]);
          setErrorText(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent
        data-slot="bot-migration-dialog"
        showCloseButton={false}
        className="gap-0 overflow-hidden rounded-panel border-0 bg-surface-card p-0 shadow-modal ring-1 ring-line-hair sm:max-w-120"
      >
        <DialogHeader className="flex flex-row items-center gap-3 px-5.5 pt-4.5 pb-1 text-left">
          <DialogTitle className="flex-1 text-body-lg font-semibold text-fg">{title}</DialogTitle>
          <DialogDescription className="sr-only">
            Move this Bot end-to-end encrypted along with SOUL.md, MEMORY.md, skills, routines,
            conversation history, tasks, and webhook routes.
          </DialogDescription>
          <button
            type="button"
            aria-label="Close"
            onClick={() => onOpenChange(false)}
            className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular text-fg-subtle transition-colors outline-none hover:bg-fill-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </DialogHeader>

        <div className="flex flex-col gap-4 px-5.5 pt-3 pb-5">
          <p className="m-0 text-body text-fg-muted">
            Transfers SOUL.md, MEMORY.md, Skills, Routines, conversation history, and tasks
            end-to-end encrypted. External webhook URLs stay unchanged.
          </p>

          {builtInDestinations.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-label text-fg-muted">Destination</span>
              <div
                role="radiogroup"
                aria-label="Destination environment"
                className="overflow-hidden rounded-card bg-fill-regular"
              >
                {builtInDestinations.map((dest, index) => {
                  const selected = dest.environmentId === effectiveTargetId;
                  return (
                    <button
                      key={dest.environmentId}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-slot="migration-destination-option"
                      data-environment-id={dest.environmentId}
                      onClick={() => setSelectedTargetId(dest.environmentId)}
                      className={cn(
                        "flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3.5 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
                        index > 0 && "border-t border-line-hair",
                        selected && "bg-fill-selected font-medium",
                      )}
                    >
                      {dest.kind === "cloud" ? (
                        <Cloud aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                      ) : (
                        <Laptop aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{dest.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : needsAutoProvision ? (
            <div className="flex items-center gap-2.5 rounded-card bg-fill-regular px-3.5 py-3 text-body text-fg-muted">
              <Cloud aria-hidden="true" className="size-4 flex-none" />
              <span>A new Cloud environment will be provisioned automatically for {bot.name}.</span>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-card bg-fill-regular px-3.5 py-3 text-body text-fg-muted">
              <Laptop aria-hidden="true" className="size-4 flex-none" />
              <span>Open Sigo on an online local computer to move {bot.name} back to local.</span>
            </div>
          )}

          {activeTasks.length > 0 && (
            <div
              data-slot="migration-active-tasks-warning"
              role="alert"
              className="flex flex-col gap-2 rounded-card bg-status-attention-dim p-3.5 ring-1 ring-status-attention-ring"
            >
              <div className="flex items-center gap-2 text-body font-semibold text-status-attention">
                <AlertTriangle aria-hidden="true" className="size-4 flex-none" />
                <span>
                  {activeTasks.length} active {activeTasks.length === 1 ? "task is" : "tasks are"}{" "}
                  still in progress
                </span>
              </div>
              <ul className="m-0 flex flex-col gap-1 pl-5 text-label text-fg">
                {activeTasks.map((task) => (
                  <li key={task.id}>
                    <span className="font-mono text-fg-subtle">#{task.number}</span> {task.title}
                  </li>
                ))}
              </ul>
              <p className="m-0 text-label text-fg-muted">
                Wait for them to finish, or interrupt the in-progress tasks now. Tasks waiting for
                your acceptance are preserved automatically.
              </p>
            </div>
          )}

          {cloudQuotaBlocked && (
            <p
              data-slot="migration-cloud-blocked"
              className="m-0 rounded-card bg-fill-regular px-3.5 py-2.5 text-label text-fg-muted"
            >
              {cloudBlockedReason}
            </p>
          )}

          {errorText && (
            <p data-slot="migration-error" role="alert" className="m-0 text-label text-danger">
              {errorText}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            {activeTasks.length > 0 ? (
              <>
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  disabled={busy}
                  data-slot="migration-interrupt-confirm"
                  onClick={() => void runMigration(true)}
                >
                  {busy ? "Moving…" : "Interrupt running tasks and move"}
                </Button>
                <Button
                  type="button"
                  size="small"
                  variant="primary"
                  disabled={busy}
                  data-slot="migration-wait-retry"
                  onClick={() => void runMigration(false)}
                >
                  Wait and retry
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={busy || cloudQuotaBlocked || (!effectiveTargetId && !needsAutoProvision)}
                data-slot="migration-start-button"
                onClick={() => void runMigration(false)}
              >
                <ArrowRightLeft aria-hidden="true" className="size-3.5" />
                <span>
                  {busy
                    ? "Moving…"
                    : direction === "to_cloud"
                      ? "Move to cloud environment"
                      : "Move back to local"}
                </span>
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
