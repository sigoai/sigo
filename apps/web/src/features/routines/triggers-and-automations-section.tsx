import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import type { RoutineSummary } from "@sigo/routines/contract";
import { Check, Copy, X } from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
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
import { createBotDrafts, useStoredBotDraft, writeBotDraft } from "../bots/bot-drafts.ts";
import { BotHomePage } from "../bots/bot-home-card.tsx";
import { BOT_HOME_TITLES } from "../bots/bot-home-view.ts";
import {
  BOT_SETTINGS_ROW_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsNote,
  BotSettingsRowText,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";
import { RoutineDetail, type RoutineContext } from "./routine-detail.tsx";
import { RoutineEditorForm } from "./routine-editor.tsx";
import {
  buildTriggerFromForm,
  defaultFormState,
  formStateFromRoutine,
  type RoutineFormState,
} from "./routine-form.ts";
import { RoutineList, RoutineMenu } from "./routine-list.tsx";
import { useBotRoutines } from "./routines-api.ts";

/** The routine that is being written, and the address that is shown once: leaving Settings loses neither. */
const forms = createBotDrafts<RoutineFormState>();
const oneTimeUrls = createBotDrafts<{ readonly routineName: string; readonly url: string }>();

/**
 * Routines, a page of Bot settings (DeskBotMaterials `view=routines|routinesEmpty`): what starts the Bot by itself.
 * Manages `Schedule`, deterministic hysteresis `Condition`, and sealed `Webhook` Routines,
 * displays one-time Webhook URLs strictly once on creation, and exposes per-Bot push muting.
 */
export function RoutinesPage({
  environmentId,
  botId,
  botName,
  online = true,
  initialId,
  onBack,
  ...context
}: RoutineContext & {
  readonly initialId?: string | undefined;
  readonly environmentId: string;
  readonly botId: string;
  readonly botName: string;
  readonly onBack: () => void;
}) {
  const { data, isLoading, create, update, toggle, remove, setMuted, runNow } = useBotRoutines(
    environmentId,
    botId,
    online,
  );
  const bot = { environmentId, botId };
  const form = useStoredBotDraft(forms, bot, "routine");
  const setForm = (next: RoutineFormState | null) =>
    writeBotDraft(forms, bot, "routine", next ?? undefined);
  const oneTimeUrl = useStoredBotDraft(oneTimeUrls, bot, "webhook");
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [selectedId, setSelectedId] = useState<string | undefined>(initialId);
  const [pendingDelete, setPendingDelete] = useState<RoutineSummary | null>(null);

  const page = { title: BOT_HOME_TITLES.routines, to: BOT_HOME_TITLES.settings, onBack };
  if (isLoading || !data) {
    return (
      <BotHomePage {...page}>
        <BotSettingsNote>{online ? "Loading..." : "Computer offline"}</BotSettingsNote>
      </BotHomePage>
    );
  }

  const routines = data.routines;
  const selected = routines.find((r) => r.id === selectedId);
  const muted = data.notificationsMuted;

  function finish({
    routine,
    oneTimeWebhookUrl,
  }: {
    readonly routine: RoutineSummary;
    readonly oneTimeWebhookUrl?: string | undefined;
  }) {
    setForm(null);
    setSelectedId(undefined);
    if (!oneTimeWebhookUrl) return;
    writeBotDraft(oneTimeUrls, bot, "webhook", {
      routineName: routine.name,
      url: oneTimeWebhookUrl,
    });
    setCopiedUrl(false);
  }

  const mutation = form?.mode === "create" ? create : update;
  const submitted = mutation.variables?.trigger;
  const cronError =
    submitted?.kind === "schedule" &&
    submitted.cron === form?.cron.trim() &&
    isDaemonRpcError(mutation.error) &&
    mutation.error.domainCode === DOMAIN_CODES.INVALID_SCHEDULE
      ? mutation.error.rpcMessage
      : undefined;

  function handleSubmit() {
    if (!form) return;
    const trigger = buildTriggerFromForm(form);
    if (!trigger && form.triggerKind === "schedule" && form.repeat === "interval") return;
    const name = form.name.trim();
    const instructions = form.instructions.trim();
    if (!name || !instructions) {
      toast.error("Name and instructions are required.");
      return;
    }
    if (!trigger) {
      toast.error("Check the trigger configuration and try again.");
      return;
    }
    const cooldownMins = Number(form.cooldownMinutes);
    const cooldownMs =
      Number.isFinite(cooldownMins) && cooldownMins >= 0 ? Math.round(cooldownMins * 60_000) : 0;

    function showFailure(error: unknown, message: string) {
      // The cron parser belongs to the Runtime. Its correction appears under the field.
      if (
        isDaemonRpcError(error) &&
        error.domainCode === DOMAIN_CODES.INVALID_SCHEDULE &&
        form?.repeat === "cron"
      )
        return;
      toast.error(message);
    }
    if (form.mode === "create") {
      // Not the callbacks of `mutate`: they are not called once Settings is left.
      void create.mutateAsync({ name, instructions, trigger, cooldownMs }).then(
        (res) => {
          finish(res);
          toast.success(`Created routine "${res.routine.name}".`);
        },
        (error: unknown) =>
          showFailure(error, "Could not create routine. Check schedule syntax and fields."),
      );
      return;
    }

    if (!form.editingId) return;
    void update
      .mutateAsync({
        routineId: form.editingId,
        ...(form.editingVersion !== undefined && { expectedVersion: form.editingVersion }),
        name,
        instructions,
        trigger,
        cooldownMs,
      })
      .then(
        (res) => {
          finish(res);
          toast.success(`Updated routine "${res.routine.name}".`);
        },
        (error: unknown) =>
          showFailure(error, "Could not update routine (it may have changed concurrently)."),
      );
  }

  function confirmDelete(routine: RoutineSummary) {
    setPendingDelete(null);
    remove.mutate(
      { routineId: routine.id, expectedVersion: routine.version },
      {
        onSuccess() {
          if (form?.editingId === routine.id) setForm(null);
          toast.success(`Deleted routine "${routine.name}".`);
        },
      },
    );
  }

  const dismissUrl = () => writeBotDraft(oneTimeUrls, bot, "webhook", undefined);

  function handleCopyOneTimeUrl() {
    if (!oneTimeUrl) return;
    void navigator.clipboard?.writeText(oneTimeUrl.url).then(
      () => {
        setCopiedUrl(true);
        toast.success("Copied webhook URL to clipboard.");
      },
      () => {
        toast.error("Could not copy URL automatically; select and copy it manually.");
      },
    );
  }

  const addRoutineButton = (
    <button
      type="button"
      disabled={!online}
      data-slot="routine-add-button"
      aria-label="Add a routine"
      aria-expanded={form?.mode === "create"}
      onClick={() => setForm(form ? null : defaultFormState())}
      className={`${BOT_SETTINGS_TEXT_ACTION_CLASS} mr-0`}
    >
      Add…
    </button>
  );

  return (
    <>
      <BotHomePage
        {...page}
        {...(selected
          ? {
              to: form ? selected.name : "Routines",
              action: !form && (
                <RoutineMenu
                  routine={selected}
                  removePending={!online || remove.isPending}
                  onDelete={setPendingDelete}
                />
              ),
              onBack: () => {
                if (form) setForm(null);
                else setSelectedId(undefined);
              },
            }
          : { action: addRoutineButton })}
      >
        {/* One-time Webhook URL reveal banner (never shown again after dismissal or reload) */}
        {oneTimeUrl && (
          <div
            data-slot="routine-one-time-webhook-url"
            className="flex flex-col gap-2 rounded-card bg-status-attention-dim p-3 ring-1 ring-status-attention-ring"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-label font-semibold text-status-attention">
                Copy webhook URL for {oneTimeUrl.routineName}
              </span>
              <button
                type="button"
                aria-label="Dismiss webhook URL"
                data-slot="routine-one-time-url-dismiss"
                onClick={dismissUrl}
                className="grid size-6 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            </div>
            <span className="text-label text-fg-muted">
              Shown once only. Sigo stores only a hash of this token. Copy it now before dismissing.
            </span>
            <code
              data-slot="routine-one-time-url-value"
              className="rounded-inner bg-surface-card px-2.5 py-1.5 font-mono text-label break-all text-fg ring-1 ring-line-hair"
            >
              {oneTimeUrl.url}
            </code>
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="small"
                variant="secondary"
                data-slot="routine-one-time-url-copy"
                onClick={handleCopyOneTimeUrl}
              >
                {copiedUrl ? (
                  <Check aria-hidden="true" className="size-3.5 text-status-done" />
                ) : (
                  <Copy aria-hidden="true" className="size-3.5" />
                )}
                <span>{copiedUrl ? "Copied" : "Copy URL"}</span>
              </Button>
              <Button type="button" size="small" variant="primary" onClick={dismissUrl}>
                Done
              </Button>
            </div>
          </div>
        )}

        {form && online && (
          <RoutineEditorForm
            botName={botName}
            computer={context.computer ?? "this computer"}
            form={form}
            setForm={setForm}
            cronError={cronError}
            createPending={create.isPending}
            updatePending={update.isPending}
            onSubmit={handleSubmit}
            onDelete={() => {
              const editing = routines.find((routine) => routine.id === form.editingId);
              if (editing) setPendingDelete(editing);
            }}
          />
        )}

        {selected ? (
          (!form || !online) && (
            <RoutineDetail
              {...context}
              environmentId={environmentId}
              online={online}
              toggle={toggle}
              runNow={runNow}
              botName={botName}
              routine={selected}
              onEdit={(routine) => setForm(formStateFromRoutine(routine))}
            />
          )
        ) : (
          <>
            {!online && <BotSettingsNote>Computer offline</BotSettingsNote>}
            <BotSettingsSection
              label={BOT_HOME_TITLES.routines}
              quiet
              lined
              data-slot="bot-triggers-and-automations"
            >
              <RoutineList
                routines={routines}
                botName={botName}
                togglePending={!online || toggle.isPending}
                removePending={!online || remove.isPending}
                onToggle={(routine, enabled) =>
                  toggle.mutate({
                    routineId: routine.id,
                    enabled,
                    expectedVersion: routine.version,
                  })
                }
                onOpen={(routine) => setSelectedId(routine.id)}
                onEdit={(routine) => setForm(formStateFromRoutine(routine))}
                onDelete={setPendingDelete}
              />
            </BotSettingsSection>
            {routines.length > 0 && (
              <BotSettingsSection label="Notices" quiet>
                {/* Per-Bot push notification mute (suppresses alerts without suppressing conversation runs) */}
                <div className={BOT_SETTINGS_ROW_CLASS}>
                  <BotSettingsRowText title="Notify me about these" />
                  <Switch
                    aria-label="Notify me about these"
                    data-slot="routine-bot-notify-switch"
                    size="md"
                    checked={!muted}
                    disabled={!online || setMuted.isPending}
                    onCheckedChange={(next) => setMuted.mutate(!next)}
                  />
                </div>
              </BotSettingsSection>
            )}
          </>
        )}
      </BotHomePage>
      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{pendingDelete?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              The Bot stops this routine. This can&rsquo;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-slot="routine-delete-confirm"
              onClick={() => {
                if (pendingDelete) confirmDelete(pendingDelete);
              }}
            >
              Delete routine
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
