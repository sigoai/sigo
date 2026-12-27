import {
  captureShortcutTrigger,
  desktopPageZoomAction,
  matchesTerminalExit,
  explicitlyPassesShortcut,
  isWebHostKey,
  isTerminalViewShortcut,
  matchEffectiveShortcut,
  shortcutTriggerLabel,
} from "@sigo/keymap";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { Button, NativeSelect, NativeSelectOption, SettingsRow } from "../../ui/index.ts";
import { isKeyboardLayoutPending, semanticCharacter } from "../keyboard/keyboard-layout.ts";
import { shortcutCommandTitle } from "../keyboard/shortcut-commands.ts";
import {
  isComposingKey,
  shortcutAvailableNow,
  useShortcutConfiguration,
} from "../keyboard/shortcuts.ts";
import { SettingsField } from "./settings-field.tsx";
import { isDesktopMacBrowser, webShortcutImpact } from "./web-shortcut-impact.ts";

type Context = "terminal" | "output" | "workbench";

export function ShortcutDiagnostic() {
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<Context>("terminal");
  const [focused, setFocused] = useState(false);
  const [result, setResult] = useState<string>();
  const area = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const stopCapture = useRef<() => void>(() => {});
  const configuration = useShortcutConfiguration();
  const desktopMac = isDesktopMacBrowser(
    configuration.environment,
    navigator.platform,
    navigator.maxTouchPoints,
  );

  useLayoutEffect(() => {
    if (open) area.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      opener.current?.focus();
    }
  }, [open]);
  const inspect = useEffectEvent((event: KeyboardEvent) => {
    if (
      !open ||
      event.target !== area.current ||
      event.target !== document.activeElement ||
      !document.hasFocus() ||
      document.hidden ||
      event.repeat ||
      !event.cancelable ||
      isComposingKey(event) ||
      event.getModifierState("AltGraph") ||
      (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) ||
      (!event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        ["Enter", "Escape", " "].includes(event.key))
    )
      return;
    const press = {
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      isComposing: event.isComposing,
      altGraph: event.getModifierState("AltGraph"),
      character:
        configuration.environment.host === "desktop" &&
        configuration.environment.platform !== "other"
          ? semanticCharacter(
              configuration.environment.layout,
              event,
              configuration.environment.platform,
            )
          : undefined,
    };
    const trigger = captureShortcutTrigger("character", press);
    if (!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    const { environment, effective } = configuration;
    const scope = context === "workbench" ? "workbench" : "terminal";
    const zoom =
      environment.host === "desktop" &&
      context === "workbench" &&
      desktopPageZoomAction(press, environment.apple ?? environment.platform === "macos");
    const host =
      environment.host === "web" &&
      isWebHostKey(press, environment.apple ?? false, {
        platform: environment.platform,
        browser: environment.browser ?? "other",
      });
    const match = (available: boolean) => {
      const canMatch = (id: Parameters<typeof shortcutAvailableNow>[0]) =>
        !available || shortcutAvailableNow(id);
      if (context !== "output")
        return matchEffectiveShortcut(effective, environment, scope, press, canMatch);
      if (environment.host !== "desktop") return undefined;
      return (
        matchEffectiveShortcut(effective, environment, "workbench", press, canMatch) ??
        matchEffectiveShortcut(
          effective,
          environment,
          "terminal",
          press,
          (id) => isTerminalViewShortcut(id) && canMatch(id),
        )
      );
    };
    const action = match(true) ?? match(false);
    const browserAction = webShortcutImpact(environment, press, desktopMac);
    const exit = environment.terminalExit;
    const terminalExit =
      context === "terminal" && exit !== undefined && matchesTerminalExit(press, exit);
    const clipboard =
      !press.altKey &&
      !press.shiftKey &&
      (environment.apple ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey) &&
      (press.key.toLowerCase() === "v" || (environment.apple && press.key.toLowerCase() === "c"));
    const passedToTerminal =
      context === "terminal" && explicitlyPassesShortcut(effective, environment, press);
    const browserFallback = context !== "terminal" && browserAction;
    const owner = terminalExit
      ? "Terminal: Back to output area"
      : zoom || host || clipboard
        ? "Handled by host"
        : browserFallback
          ? `Host: ${browserFallback}`
          : action
            ? `App: ${shortcutCommandTitle(action)} · ${shortcutAvailableNow(action) ? "Available now" : "Unavailable now; not consumed, downstream owner unconfirmed"}`
            : passedToTerminal
              ? "Passed to terminal"
              : "Unmatched; owner unconfirmed";
    const layout =
      isKeyboardLayoutPending() || !environment.layout ? " · Keyboard layout unconfirmed" : "";
    const contextLabel =
      context === "terminal"
        ? "Terminal input"
        : context === "output"
          ? "Terminal output"
          : "Workbench";
    const ordinaryCharacter =
      trigger.kind === "character" && !event.ctrlKey && !event.altKey && !event.metaKey;
    const label = ordinaryCharacter
      ? "Ordinary character"
      : shortcutTriggerLabel(trigger, environment.apple ?? false);
    setResult(`${label} · ${contextLabel} · ${owner}${layout}`);
  });
  useLayoutEffect(() => {
    if (!open || !focused) return;
    stopCapture.current();
    const onKeyDown = (event: KeyboardEvent) => inspect(event);
    const stop = () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", interrupted);
      document.removeEventListener("visibilitychange", visibilityChanged);
      stopCapture.current = () => {};
    };
    const interrupted = () => {
      stop();
      setResult(undefined);
      setFocused(false);
      setOpen(false);
    };
    const visibilityChanged = () => {
      if (document.hidden) interrupted();
    };
    stopCapture.current = stop;
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", interrupted);
    document.addEventListener("visibilitychange", visibilityChanged);
    return stop;
  }, [open, focused]);

  function endCapture() {
    stopCapture.current();
    setFocused(false);
    setResult(undefined);
  }

  if (!open)
    return (
      <SettingsRow
        role="region"
        aria-label="Shortcut diagnostics"
        label="Test a shortcut"
        description="See which part of Sigo receives a key press"
      >
        <Button
          ref={opener}
          type="button"
          variant="secondary"
          size="small"
          onClick={() => setOpen(true)}
        >
          Test shortcut
        </Button>
      </SettingsRow>
    );
  return (
    <SettingsRow
      role="region"
      aria-label="Shortcut diagnostics"
      layout="stacked"
      label="Test a shortcut"
      description="Shows only the current press and clears when focus leaves the test area. If nothing shows, the system or browser took the key"
    >
      <div className="flex flex-col gap-3">
        <SettingsField label="Preview context" htmlFor="shortcut-diagnostic-context">
          <NativeSelect
            id="shortcut-diagnostic-context"
            className="h-7.5"
            value={context}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "terminal" || value === "output" || value === "workbench")
                setContext(value);
              setResult(undefined);
            }}
          >
            <NativeSelectOption value="terminal">Terminal input</NativeSelectOption>
            <NativeSelectOption value="output">Terminal output</NativeSelectOption>
            <NativeSelectOption value="workbench">Workbench</NativeSelectOption>
          </NativeSelect>
        </SettingsField>
        <div className="flex flex-wrap gap-2">
          <Button
            ref={area}
            type="button"
            variant="secondary"
            size="small"
            data-shortcut-diagnostic-active
            onFocus={() => setFocused(true)}
            onBlur={endCapture}
          >
            Test area
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="small"
            onClick={() => {
              restoreFocus.current = true;
              endCapture();
              setOpen(false);
            }}
          >
            Close test
          </Button>
        </div>
        {result && (
          <p role="status" className="m-0 text-label leading-4.5">
            {result}
          </p>
        )}
      </div>
    </SettingsRow>
  );
}
