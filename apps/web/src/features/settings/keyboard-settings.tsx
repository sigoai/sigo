import { isShortcutId, type ShortcutId } from "@sigo/keymap";
import { useId, useRef, useState, type RefObject } from "react";

import { Button, Input, Kbd, SettingsGroup, SettingsRow } from "../../ui/index.ts";
import { filterPaletteRows } from "../workbench/command-palette.ts";
import { useShortcutConfiguration } from "../workbench/shortcuts.ts";
import {
  useActionPresentation,
  type PresentedAction,
} from "../workbench/use-action-presentation.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { ClipboardSettings } from "./clipboard-settings.tsx";
import { KeyboardBackupSettings } from "./keyboard-backup-settings.tsx";
import { OptionSettings } from "./option-settings.tsx";
import { ShortcutBindingEditor } from "./shortcut-binding-editor.tsx";
import { ShortcutDiagnostic } from "./shortcut-diagnostic.tsx";
import { TerminalExitCalibration } from "./terminal-exit-calibration.tsx";

export function KeyboardSettings() {
  const { host } = useWorkbench();
  const keyboardHost = host ? "desktop" : "web";
  return (
    <div className="flex flex-col gap-4">
      <ClipboardSettings desktop={host} />
      <OptionSettings host={keyboardHost} />
      <KeyboardBackupSettings host={keyboardHost} />
      <ShortcutDiagnostic />
      <KeyboardActionList desktop={host} />
    </div>
  );
}

function KeyboardActionList({ desktop }: { desktop: boolean }) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<ShortcutId>();
  const [feedback, setFeedback] = useState<string>();
  const [calibrating, setCalibrating] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const calibrationButton = useRef<HTMLButtonElement>(null);
  const actions = useActionPresentation();
  const rows = filterPaletteRows(actions, query);

  return (
    <section aria-label="Shortcuts overview" className="flex flex-col gap-3">
      <label
        htmlFor="keyboard-action-search"
        className="ml-3 text-label font-semibold text-fg-subtle"
      >
        Search actions, keys or scope
      </label>
      <Input
        ref={search}
        id="keyboard-action-search"
        type="search"
        className="h-8 border-0 bg-fill-regular px-3.5 text-body"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setEditing(undefined);
        }}
      />
      {feedback && (
        <p role="status" className="m-0 text-body-sm text-fg-muted">
          {feedback}
        </p>
      )}
      {rows.length > 0 ? (
        <SettingsGroup>
          <ul aria-label="App actions" className="m-0 list-none p-0 pl-panel-p">
            {rows.map((action) => (
              <KeyboardActionRow
                key={action.id}
                action={action}
                expanded={editing === action.id}
                calibrationButton={calibrationButton}
                onCalibrate={
                  action.id === "leave-terminal-input" ? () => setCalibrating(true) : undefined
                }
                onEdit={(id) => {
                  setFeedback(undefined);
                  setEditing(editing === id ? undefined : id);
                }}
                onDone={(message) => {
                  setEditing(undefined);
                  setFeedback(message);
                }}
              />
            ))}
          </ul>
        </SettingsGroup>
      ) : (
        <p role="status" className="m-0 text-body-sm text-fg-muted">
          No matching actions found
        </p>
      )}
      {!query.trim() && (
        <SettingsGroup>
          <SettingsRow
            label="Managed by system"
            description={
              desktop
                ? "App hide, quit, edit, and window menu system actions are managed by the desktop host."
                : "Tabs, windows, address bar, printing, and browser zoom are managed by the browser."
            }
          />
        </SettingsGroup>
      )}
      {calibrating && (
        <TerminalExitCalibration
          host={desktop ? "desktop" : "web"}
          onClose={() => setCalibrating(false)}
          onReturn={() => {
            const target = calibrationButton.current;
            if (target?.isConnected) target.focus();
            else search.current?.focus();
          }}
        />
      )}
    </section>
  );
}

function KeyboardActionRow({
  action,
  expanded,
  calibrationButton,
  onCalibrate,
  onEdit,
  onDone,
}: {
  action: PresentedAction;
  expanded: boolean;
  calibrationButton: RefObject<HTMLButtonElement | null>;
  onCalibrate: (() => void) | undefined;
  onEdit: (id: ShortcutId) => void;
  onDone: (message?: string) => void;
}) {
  const configuration = useShortcutConfiguration();
  const button = useRef<HTMLButtonElement>(null);
  const editorId = useId();
  const id = isShortcutId(action.id) ? action.id : undefined;
  const scopes = action.editableScopes;
  const editable = id !== undefined && scopes && scopes.length > 0;
  return (
    <li className="mr-panel-p grid min-h-row-comfy grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-2.5 not-first:border-t not-first:border-line-hair max-sm:grid-cols-1">
      <div>
        <span className="text-body font-medium">{action.label}</span>
        <p className="m-0 text-body-sm text-fg-muted">
          {action.scope} · {action.target}
        </p>
        <p className="m-0 text-body-sm text-fg-muted">
          {action.unavailable ? `Unavailable · ${action.unavailable}` : action.condition}
        </p>
        {action.id === "leave-terminal-input" && (
          <p className="m-0 text-body-sm text-fg-muted">
            The current exit key is replaced only after you test and save a new combination.
          </p>
        )}
      </div>
      <div className="flex max-w-60 flex-wrap items-center justify-end gap-2 max-sm:justify-start">
        {action.bindings.map((binding, index) => (
          <span key={binding} className="inline-flex items-center gap-1.5">
            {index > 0 && <span className="text-caption text-fg-muted">alias</span>}
            <Kbd variant="capsule">{binding}</Kbd>
          </span>
        ))}
        {action.mode && <span className="text-caption text-fg-muted">{action.mode}</span>}
        {(action.bindingStatus ?? (action.bindings.length === 0 ? "Unbound" : undefined)) && (
          <span className="text-body-sm text-fg-muted">{action.bindingStatus ?? "Unbound"}</span>
        )}
        {editable && (
          <Button
            ref={button}
            type="button"
            size="small"
            variant="secondary"
            aria-label={`Edit the ${action.label} shortcut`}
            aria-expanded={expanded}
            aria-controls={expanded ? editorId : undefined}
            onClick={() => onEdit(id)}
          >
            Edit
          </Button>
        )}
        {onCalibrate && (
          <Button
            ref={calibrationButton}
            type="button"
            size="small"
            variant="secondary"
            aria-haspopup="dialog"
            onClick={onCalibrate}
          >
            Recalibrate exit key
          </Button>
        )}
      </div>
      {editable && expanded && (
        <div className="col-span-full" id={editorId}>
          <ShortcutBindingEditor
            action={id}
            label={action.label}
            scopes={scopes}
            configuration={configuration}
            onDone={(message, restoreFocus = true) => {
              if (restoreFocus) button.current?.focus();
              onDone(message);
            }}
          />
        </div>
      )}
    </li>
  );
}
