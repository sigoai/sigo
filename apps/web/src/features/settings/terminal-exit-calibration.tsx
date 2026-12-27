import {
  DESKTOP_TERMINAL_EXIT,
  DESKTOP_TERMINAL_EXIT_CANDIDATES,
  matchesTerminalExit,
  terminalExitLabel,
  WEB_TERMINAL_EXIT_CANDIDATES,
  type DesktopTerminalExit,
  type KeyboardPreferences,
  type ShortcutOverride,
} from "@sigo/keymap";
import { useEffect, useRef, useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Kbd,
} from "../../ui/index.ts";
import { shortcutCommandTitle } from "../keyboard/shortcut-commands.ts";
import {
  consumeFocusKey,
  isComposingKey,
  readShortcutConfiguration,
  useShortcutConfiguration,
} from "../keyboard/shortcuts.ts";
import {
  readTerminalExit,
  saveTerminalKeyboardCalibration,
} from "./terminal-keyboard-preferences.ts";

export function TerminalExitCalibration({
  host,
  onClose,
  onReturn,
}: {
  host: KeyboardPreferences["host"];
  onClose: () => void;
  onReturn: () => void;
}) {
  const desktop = host === "desktop";
  const candidates = desktop ? DESKTOP_TERMINAL_EXIT_CANDIDATES : WEB_TERMINAL_EXIT_CANDIDATES;
  const configuration = useShortcutConfiguration();
  const [initialExit] = useState(() => readTerminalExit(host));
  const [attempt, setAttempt] = useState<{
    key: DesktopTerminalExit;
    phase: "waiting" | "missing" | "received" | "saving" | "storage-error";
  }>({
    key: desktop
      ? (candidates.find((candidate) => candidate !== initialExit) ?? candidates[0])
      : candidates[0],
    phase: "waiting",
  });
  const capture = useRef<HTMLDivElement>(null);
  const { key, phase } = attempt;
  const conflicts = desktop ? findConflicts(configuration, configuration.overrides, key) : [];
  const [saveError, setSaveError] = useState<string>();
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setTimeout(() => {
      setAttempt((current) =>
        current.key === key && current.phase === "waiting"
          ? { ...current, phase: "missing" }
          : current,
      );
    }, 8_000);
    return () => clearTimeout(timer);
  }, [key, phase]);
  const status = {
    waiting: "Waiting for a test press in this area.",
    missing: desktop
      ? "No combination received. It may have been handled by the system or assistive technology. Try another combination, or cancel calibration."
      : "No combination received. It may have been handled by the system, browser, or assistive technology. Try another combination, or cancel.",
    received: desktop
      ? "Combination received. Confirm that the system and assistive technology took no other action before saving."
      : "Combination received. Confirm that the browser, system, and assistive technology took no other action before saving.",
    saving: "Saving exit shortcut.",
    "storage-error":
      saveError ?? "Could not save exit shortcut. Check local settings storage and try again.",
  }[phase];

  async function save() {
    if ((phase !== "received" && phase !== "storage-error") || conflicts.length > 0) return;
    setAttempt({ key, phase: "saving" });
    const saved = await saveTerminalKeyboardCalibration(key, host, (current) => {
      if (!capture.current?.isConnected) return false;
      const effective = current.terminalExit ?? (desktop ? DESKTOP_TERMINAL_EXIT : undefined);
      if (effective !== initialExit) {
        setSaveError("Exit shortcut was changed elsewhere. Close and recalibrate.");
        return false;
      }
      if (desktop && findConflicts(readShortcutConfiguration(), current.bindings, key).length > 0) {
        setSaveError(
          "This combination conflicts with an existing terminal binding. Choose another combination or update the binding first.",
        );
        return false;
      }
      setSaveError(undefined);
      return true;
    });
    if (!capture.current?.isConnected) return;
    if (saved) onClose();
    else setAttempt({ key, phase: "storage-error" });
  }

  function receive(event: KeyboardEvent) {
    if (
      phase === "saving" ||
      event.target !== capture.current ||
      document.activeElement !== capture.current ||
      !event.isTrusted ||
      !matchesTerminalExit(event, key) ||
      !consumeFocusKey(event)
    )
      return false;
    setAttempt({ key, phase: "received" });
    return true;
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && phase !== "saving") onClose();
      }}
    >
      <DialogContent
        data-workbench-settings=""
        anchor="top"
        size="lg"
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          receive(event);
          if (phase === "saving" || isComposingKey(event) || (desktop && event.shiftKey))
            event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          capture.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturn();
        }}
      >
        <DialogHeader>
          <DialogTitle>Calibrate exit shortcut</DialogTitle>
          <DialogDescription>
            {desktop
              ? "Press the exit combination in the area below. After saving, the new combination replaces the current exit shortcut."
              : "Press the exit combination in the area below. Once confirmed, press it while typing to return to the output area. Your current exit key stays until you save a new one."}
          </DialogDescription>
        </DialogHeader>
        <div
          ref={capture}
          role="region"
          aria-label="Test exit combination"
          tabIndex={0}
          className="grid min-h-13 place-items-center rounded-card bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          onKeyDown={(event) => {
            if (receive(event.nativeEvent)) event.stopPropagation();
          }}
        >
          <Kbd>{terminalExitLabel(key)}</Kbd>
        </div>
        <p role="status" className="text-label leading-4.5 text-fg-muted">
          {conflicts.length > 0
            ? `This combination conflicts with terminal bindings for ${conflicts.join(", ")}. Choose another combination or update the binding first.`
            : status}
        </p>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={phase === "saving"} onClick={onClose}>
            Cancel
          </Button>
          {(desktop || phase !== "waiting") && (
            <Button
              type="button"
              variant="secondary"
              disabled={phase === "saving"}
              onClick={() => {
                setAttempt({
                  key:
                    candidates[
                      (candidates.findIndex((candidate) => candidate === key) + 1) %
                        candidates.length
                    ] ?? candidates[0],
                  phase: "waiting",
                });
                capture.current?.focus();
              }}
            >
              Try another combination
            </Button>
          )}
          {(phase === "received" || phase === "saving" || phase === "storage-error") && (
            <Button
              type="button"
              variant="primary"
              disabled={conflicts.length > 0}
              loading={phase === "saving"}
              onClick={() => void save()}
            >
              Save exit shortcut
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function findConflicts(
  configuration: ReturnType<typeof readShortcutConfiguration>,
  bindings: readonly ShortcutOverride[],
  key: DesktopTerminalExit,
): string[] {
  return Array.from(configuration.resolveImport(bindings, key).issues).flatMap(([id, issue]) =>
    issue.reason === "terminal-exit-reserved" ? [`"${shortcutCommandTitle(id)}"`] : [],
  );
}
