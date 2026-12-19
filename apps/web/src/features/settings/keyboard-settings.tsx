import { isShortcutId, type ShortcutId } from "@sigo/keymap";
import { Search } from "lucide-react";
import { Fragment, useId, useRef, useState, type RefObject } from "react";

import { Button, Input, Kbd, SettingsGroup, SettingsSection } from "../../ui/index.ts";
import { useOptionalEnvironmentContext } from "../environment/environment-context.ts";
import { filterActionRows } from "../keyboard/command-presentation.ts";
import { useActionPresentation, type PresentedAction } from "../keyboard/command-presentation.ts";
import { shortcutCommandTitle } from "../keyboard/shortcut-commands.ts";
import { useShortcutConfiguration } from "../keyboard/shortcuts.ts";
import { ClipboardSettings } from "./clipboard-settings.tsx";
import { KeyboardBackupSettings } from "./keyboard-backup-settings.tsx";
import { OptionSettings } from "./option-settings.tsx";
import { SettingsField } from "./settings-field.tsx";
import { SHORTCUT_KEY_CLASS, ShortcutBindingEditor } from "./shortcut-binding-editor.tsx";
import { ShortcutDiagnostic } from "./shortcut-diagnostic.tsx";
import { TerminalExitCalibration } from "./terminal-exit-calibration.tsx";
import { isDesktopMacBrowser, webShortcutImpacts } from "./web-shortcut-impact.ts";

// Shortcuts page (DeskKeyboardSettings, decision 0143), in order of use: search and the Shortcuts list, then
// Terminal input (Copy on select, Option key), then Advanced (Test a shortcut, Backup and restore).

export function KeyboardSettings() {
  const host = useOptionalEnvironmentContext()?.host ?? false;
  const keyboardHost = host ? "desktop" : "web";
  return (
    <section aria-label="Shortcuts overview" className="flex flex-col gap-6">
      <KeyboardActionList desktop={host} />
      <SettingsSection title="Terminal input">
        <SettingsGroup>
          <ClipboardSettings desktop={host} />
          <OptionSettings host={keyboardHost} />
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Advanced">
        <SettingsGroup>
          <ShortcutDiagnostic />
          <KeyboardBackupSettings host={keyboardHost} />
        </SettingsGroup>
      </SettingsSection>
    </section>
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
  const rows = filterActionRows(actions, query);
  const { environment } = useShortcutConfiguration();
  const browserKeys = webShortcutImpacts(
    environment,
    isDesktopMacBrowser(environment, navigator.platform, navigator.maxTouchPoints),
  );

  return (
    <>
      <div className="flex flex-col gap-2">
        <SettingsField
          label="Search by action, key, or scope"
          htmlFor="keyboard-action-search"
          helper={!desktop && browserKeys.length > 0 && <BrowserKeysLine impacts={browserKeys} />}
        >
          <Input
            ref={search}
            id="keyboard-action-search"
            type="search"
            leftIcon={<Search aria-hidden="true" className="size-3.25 text-fg-subtle" />}
            className="h-7.5 gap-2 px-3 text-body"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setEditing(undefined);
            }}
          />
        </SettingsField>
        {feedback && (
          <p role="status" className="m-0 text-label text-fg-muted">
            {feedback}
          </p>
        )}
      </div>
      <SettingsSection title="Shortcuts">
        {rows.length > 0 ? (
          <SettingsGroup>
            <ul aria-label="App actions" className="m-0 list-none p-0">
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
          <p role="status" className="m-0 px-3 text-label text-fg-muted">
            No matching actions found
          </p>
        )}
        {!query.trim() && (
          <p className="m-0 px-3 text-label text-fg-subtle">
            {desktop
              ? "Hide, quit, edit, and window menu actions are managed by the desktop app."
              : "Tabs, windows, address bar, printing, and browser zoom are managed by the browser."}
          </p>
        )}
      </SettingsSection>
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
    </>
  );
}

/** Web: one line on the browser keys terminal input takes over, with a disclosure that lists them (decision 0143). */
function BrowserKeysLine({ impacts }: { impacts: ReturnType<typeof webShortcutImpacts> }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <>
      In terminal input, {impacts.length}{" "}
      {impacts.length === 1 ? "shortcut takes" : "shortcuts take"} over browser keys.{" "}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        className="cursor-pointer rounded-inner border-0 bg-transparent p-0 font-medium text-accent outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        onClick={() => setOpen(!open)}
      >
        {open ? "Hide" : "Show which"}
      </button>
      {open && (
        <span id={listId} className="mt-3 flex flex-col gap-2">
          <span className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 rounded-card bg-fill-faint px-3 py-2.5 text-fg-muted">
            {impacts.map(({ action, chord, browserAction }) => (
              <Fragment key={action}>
                <Kbd className={SHORTCUT_KEY_CLASS}>{chord}</Kbd>
                <span>
                  {shortcutCommandTitle(action)}{" "}
                  <span className="text-fg-subtle">instead of {browserAction}</span>
                </span>
              </Fragment>
            ))}
          </span>
          <span className="px-3">
            Outside terminal input the browser keeps its keys. Tabs, windows, address bar, zoom,
            DevTools, and printing always stay with the browser.
          </span>
        </span>
      )}
    </>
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
  const status = action.bindingStatus ?? (action.bindings.length === 0 ? "Unbound" : undefined);
  const detail = [
    action.scope,
    action.target,
    action.unavailable ? `Unavailable · ${action.unavailable}` : action.condition,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="mx-3 flex min-h-row-comfy flex-col justify-center gap-2 py-2 not-first:border-t not-first:border-line-hair">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body text-fg">{action.label}</span>
          <span className="text-label text-fg-muted">{detail}</span>
        </div>
        {/* fg-muted, not fg-subtle: 12px text on surface-group needs 4.5:1 in dark mode. */}
        <div className="flex max-w-60 flex-none flex-wrap items-center justify-end gap-1.5 text-label text-fg-muted">
          {action.bindings.map((binding, index) => (
            <Fragment key={binding}>
              {index > 0 && <span>or</span>}
              <Kbd className={SHORTCUT_KEY_CLASS}>{binding}</Kbd>
            </Fragment>
          ))}
          {action.mode === "Physical key" && <span>{action.mode}</span>}
          {status && <span>{status}</span>}
        </div>
        {editable && (
          <Button
            ref={button}
            type="button"
            size="small"
            variant="ghost"
            className="text-fg-muted"
            aria-label={
              expanded
                ? `Close the ${action.label} shortcut editor`
                : `Edit the ${action.label} shortcut`
            }
            aria-expanded={expanded}
            aria-controls={expanded ? editorId : undefined}
            onClick={() => onEdit(id)}
          >
            {expanded ? "Close" : "Edit"}
          </Button>
        )}
        {onCalibrate && (
          <Button
            ref={calibrationButton}
            type="button"
            size="small"
            variant="ghost"
            className="text-fg-muted"
            aria-haspopup="dialog"
            aria-label="Recalibrate exit key"
            onClick={onCalibrate}
          >
            Recalibrate
          </Button>
        )}
      </div>
      {editable && expanded && (
        <div id={editorId} className="pb-1">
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
