import { isShortcutId, type ShortcutId } from "@sigo/keymap";
import { Search } from "lucide-react";
import { Fragment, useId, useRef, useState, type RefObject } from "react";

import { cn, Input, Kbd, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { useOptionalEnvironmentContext } from "../environment/environment-context.ts";
import {
  filterActionRows,
  useActionPresentation,
  type PresentedAction,
} from "../keyboard/command-presentation.ts";
import { shortcutCommandTitle } from "../keyboard/shortcut-commands.ts";
import { useShortcutConfiguration } from "../keyboard/shortcuts.ts";
import { webWorkbenchClosed } from "../web-workbench-closed/web-workbench-closed.ts";
import { ClipboardSettings } from "./clipboard-settings.tsx";
import { KeyboardBackupSettings } from "./keyboard-backup-settings.tsx";
import { OptionSettings } from "./option-settings.tsx";
import { SettingsField } from "./settings-field.tsx";
import { SHORTCUT_KEY_CLASS, ShortcutBindingEditor } from "./shortcut-binding-editor.tsx";
import { ShortcutDiagnostic } from "./shortcut-diagnostic.tsx";
import { TerminalExitCalibration } from "./terminal-exit-calibration.tsx";
import { isDesktopMacBrowser, webShortcutImpacts } from "./web-shortcut-impact.ts";

// Shortcuts page (DeskKeyboardSettings, decisions 0143 and 0165), in order of use: search and the Shortcuts list, whose keys
// are the buttons that change them, then Terminal input (Copy on select, Option keys), then Advanced (Test a shortcut,
// Back up shortcuts, Restore defaults).

/** Where a key works, said plainly (decision 0165), keyed by the binding scope labels of `@sigo/commands`. */
const PLAIN_SCOPE: Readonly<Record<string, string>> = {
  Workbench: "Anywhere in the workbench",
  Space: "In the current Space",
  Tab: "In the current tab",
  Pane: "In the focused pane",
  "Terminal input": "While typing in a terminal",
  "Terminal search": "While searching a terminal",
  "Terminal output": "In the focused terminal",
};

export function KeyboardSettings() {
  const host = useOptionalEnvironmentContext()?.host ?? false;
  const keyboardHost = host ? "desktop" : "web";
  return (
    <section aria-label="Shortcuts overview" className="flex flex-col gap-9">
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
  const note = [
    rows.length > 0 && "Click a key to change it",
    !query.trim() &&
      (desktop
        ? "Hide, quit, edit, and window menu actions stay with the desktop app"
        : "Browser tabs, windows, address bar, printing, and zoom keep their keys, so some keys here differ from the desktop app"),
  ]
    .filter(Boolean)
    .join(". ");

  return (
    <>
      <div className="flex flex-col gap-2">
        <SettingsField
          label="Search shortcuts by name or key"
          htmlFor="keyboard-action-search"
          helper={
            !desktop &&
            browserKeys.length > 0 &&
            !webWorkbenchClosed() && <BrowserKeysLine impacts={browserKeys} />
          }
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
          <p role="status" className="m-0 text-label text-fg-muted">
            No matching shortcuts
          </p>
        )}
        {note && <p className="m-0 text-label text-fg-subtle">{note}</p>}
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

/** Web: one line on the browser keys the workbench takes over, with a disclosure that lists them (decision 0143). */
function BrowserKeysLine({ impacts }: { impacts: ReturnType<typeof webShortcutImpacts> }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <>
      In the workbench, {impacts.length}{" "}
      {impacts.length === 1 ? "shortcut takes" : "shortcuts take"} over browser keys.{" "}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        className="cursor-pointer rounded-inner border-0 bg-transparent p-0 font-medium text-accent underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        onClick={() => setOpen(!open)}
      >
        {open ? "Hide" : "Show which"}
      </button>
      {open && (
        <span id={listId} className="mt-3 flex flex-col gap-2">
          {/* A tinted block bleeds outward by its padding, so its keys sit on the column edge (decision 0165). */}
          <span className="-mx-3 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 rounded-card bg-fill-faint px-3 py-2.5 text-fg-muted">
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
          <span>
            The browser never gives up its keys for tabs, windows, address bar, zoom, DevTools, and
            printing. New tab, closing, and tab numbers therefore have other keys here than in the
            desktop app.
          </span>
        </span>
      )}
    </>
  );
}

/** The keys of a row: bound keys, or what happens instead ("Unbound", "Passed to terminal"); a layout problem in attention. */
function keyStatus(action: PresentedAction) {
  return action.bindingStatus ?? (action.bindings.length === 0 ? "Unbound" : undefined);
}

function RowKeys({ action, problem }: { action: PresentedAction; problem: boolean }) {
  const status = keyStatus(action);
  return (
    <>
      {action.bindings.map((binding, index) => (
        <Fragment key={binding}>
          {index > 0 && <span>or</span>}
          <Kbd className={cn(SHORTCUT_KEY_CLASS, "ring-hairline ring-line ring-inset")}>
            {binding}
          </Kbd>
        </Fragment>
      ))}
      {action.mode === "Physical key" && <span>{action.mode}</span>}
      {status && <span className={problem ? "text-status-attention" : undefined}>{status}</span>}
    </>
  );
}

/** A key that opens its editor or the exit-key calibration: a quiet button around the keycaps (decision 0165). */
const KEY_BUTTON_CLASS =
  "inline-flex min-h-6.5 max-w-60 flex-none cursor-pointer flex-wrap items-center justify-end gap-1.5 rounded-inner border-0 bg-transparent px-0.75 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus aria-expanded:ring-2 aria-expanded:ring-line-focus";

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
  const keys = action.bindings.join(" or ");
  // Everything the key button shows, so its name contains its visible text (WCAG 2.5.3).
  const shown = [keys, action.mode === "Physical key" ? action.mode : "", keyStatus(action)]
    .filter(Boolean)
    .join(", ");
  const problem = id !== undefined && configuration.effective.issues.has(id);
  const content = <RowKeys action={action} problem={problem} />;
  return (
    <li>
      <SettingsRow
        className="min-h-row-comfy py-2"
        label={action.label}
        description={PLAIN_SCOPE[action.scope] ?? action.scope}
      >
        {onCalibrate ? (
          // The exit key changes only through calibration, which keeps the old key until a new one is tested.
          <button
            ref={calibrationButton}
            type="button"
            className={KEY_BUTTON_CLASS}
            aria-haspopup="dialog"
            aria-label={keys ? `Change the exit key, ${keys}` : `Set a key for ${action.label}`}
            onClick={onCalibrate}
          >
            {keys ? content : "Set a key"}
          </button>
        ) : editable ? (
          <button
            ref={button}
            type="button"
            className={KEY_BUTTON_CLASS}
            aria-label={`Change the ${action.label} shortcut${shown ? `, ${shown}` : ""}`}
            aria-expanded={expanded}
            aria-controls={expanded ? editorId : undefined}
            onClick={() => onEdit(id)}
          >
            {content}
          </button>
        ) : (
          // fg-muted, not fg-subtle: 12px text needs 4.5:1 in dark mode.
          <span className="flex max-w-60 flex-none flex-wrap items-center justify-end gap-1.5 text-label text-fg-muted">
            {content}
          </span>
        )}
      </SettingsRow>
      {editable && expanded && (
        <div id={editorId} className="pt-1 pb-3">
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
