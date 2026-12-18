import { desktopMenuOf } from "@sigo/commands";
import {
  DESKTOP_COMMAND_IDS,
  desktopLayoutCharacter,
  desktopShortcutLayoutConfirmed,
  isPaletteEntry,
  resolveDesktopShortcut,
  type DesktopCommandId,
  type DesktopPlatform,
  type ShortcutId,
  type ShortcutPress,
} from "@sigo/keymap";
import {
  desktopShortcutCommandSchema,
  type DesktopShortcutSnapshot,
} from "@sigo/keymap/desktop-contract";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import {
  getKeyboardLayout,
  semanticCharacter,
  subscribeKeyboardLayout,
} from "./keyboard-layout.ts";

export function desktopPlatform(userAgent: string): DesktopPlatform {
  if (/Macintosh/.test(userAgent)) return "macos";
  return /Windows/.test(userAgent) ? "windows" : "linux";
}

type Scope = DesktopShortcutSnapshot["scope"];

function focusedScope(element: Element | null, isTerminalInput: boolean): Scope {
  if (!document.hasFocus() || document.hidden) return "outside";
  if (
    element?.closest(
      '[role=dialog]:not(.terminal-peek):not(.scratch-sheet):not([data-slot="file-peek"]), [role=menu], [role=alertdialog], [data-terminal-search], [inert], [hidden]',
    )
  )
    return "local";
  if (isTerminalInput) return "terminal";
  if (element?.matches('.terminal-peek, .scratch-sheet, [data-slot="file-peek"]'))
    return "workbench";
  if (
    element?.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]",
    )
  )
    return "local";
  return "workbench";
}

function activatesFocusedControl(event: KeyboardEvent): boolean {
  return (
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.key === "Enter" || event.key === " ") &&
    event.target instanceof Element &&
    event.target.closest(
      "button, a[href], [role=button], [role=link], [role=tab], [role=separator]",
    ) !== null
  );
}

function paletteUsesKey(event: KeyboardEvent): boolean {
  if (
    /^(?:Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Enter|Escape|Tab|Backspace|Delete)$/.test(
      event.key,
    )
  )
    return true;
  // cmdk navigates search results with these Ctrl combinations by default.
  if (event.ctrlKey && /^[njpk]$/.test(event.key)) return true;
  // In-palette item chords (SIGO-741): Cmd/Ctrl+K opens the action panel, Shift+Cmd/Ctrl+F toggles a Favorite.
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    /^k$/i.test(event.key) &&
    !event.shiftKey
  )
    return true;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.shiftKey && /^f$/i.test(event.key))
    return true;
  if (!(event.ctrlKey || event.metaKey)) return /^\P{C}$/u.test(event.key);
  return !event.altKey && /^[acvxyz]$/i.test(event.key);
}

interface ShortcutActions {
  available(id: ShortcutId): boolean;
  workbenchCommands(): object;
  terminalView(focus: Element | null): { has(id: ShortcutId): boolean } | undefined;
  isTerminalInput(element: Element | null): boolean;
  isTerminalOutput(element: Element): boolean;
  match(
    press: ShortcutPress,
    scope: "terminal" | "workbench",
    palette: boolean,
    viewportOnly?: boolean,
  ): ShortcutId | undefined;
  passes(press: ShortcutPress): boolean;
  labels(id: DesktopCommandId): readonly string[];
  /** Registry title of the Command for the current state. */
  title(id: DesktopCommandId): string;
  run(id: ShortcutId): "executed" | "unavailable" | "failed";
  isComposing(): boolean;
  subscribe(listener: () => void): () => void;
  layoutChanged(
    confirmed: ReadonlySet<ShortcutId>,
    layout: ReadonlyMap<string, string> | undefined,
  ): void;
}

export function startDesktopShortcuts(
  host: DesktopWorkbench["shortcuts"],
  actions: ShortcutActions,
) {
  const platform = desktopPlatform(navigator.userAgent);
  const documentId = crypto.randomUUID();
  let layout: ReadonlyMap<string, string> | undefined;
  let confirmed: ReadonlySet<ShortcutId> = new Set();
  let request = 0;
  let layoutSignature = "";
  let refutedSidebarLayout: string | undefined;
  let generation = 0;
  let firstGenerationForFocus = 0;
  let disposed = false;
  let queued = false;
  let published = 0;
  let state: DesktopShortcutSnapshot | undefined;
  let bindingsChanged = true;
  let focus: Element | null;
  let terminalView: ReturnType<ShortcutActions["terminalView"]>;
  let workbenchCommands: object | undefined;
  let page: string;

  function readState() {
    const element = document.activeElement;
    const scope = focusedScope(element, actions.isTerminalInput(element));
    const view = actions.terminalView(element);
    const commands = actions.workbenchCommands();
    const palette = element
      ?.closest("[role=dialog], [role=menu], [role=alertdialog]")
      ?.matches("[data-command-palette]");
    const available = DESKTOP_COMMAND_IDS.filter(
      (id) =>
        scope !== "outside" &&
        (scope !== "local" || (isPaletteEntry(id) && palette)) &&
        actions.available(id) &&
        (id !== "settings" || platform === "macos" || scope !== "terminal"),
    );
    const titles = DESKTOP_COMMAND_IDS.map((id) => actions.title(id));
    const path = window.location.href;
    const checkBindings = bindingsChanged;
    bindingsChanged = false;
    const newFocus =
      focus !== element || terminalView !== view || page !== path || state?.scope !== scope;
    if (
      state &&
      !newFocus &&
      workbenchCommands === commands &&
      state.menu.every(
        ({ action, title, labels }, index) =>
          title === titles[index] &&
          (!checkBindings || labels.join("\0") === actions.labels(action).join("\0")),
      ) &&
      state.available.join() === available.join()
    )
      return state;
    if (newFocus) {
      const drift: unknown[] = Reflect.get(window, "tmpShortcutDrift") ?? [];
      Reflect.set(window, "tmpShortcutDrift", drift);
      drift.push({
        generation: generation + 1,
        t: Math.round(performance.now()),
        focus: focus !== element,
        focusTag: `${element?.tagName}:${element?.getAttribute("aria-label")}`,
        view: terminalView !== view,
        page: page !== path ? `${page} -> ${path}` : false,
        scope: state?.scope !== scope ? `${state?.scope} -> ${scope}` : false,
      });
      firstGenerationForFocus = generation + 1;
    }
    focus = element;
    terminalView = view;
    workbenchCommands = commands;
    page = path;
    const next: DesktopShortcutSnapshot = {
      document: documentId,
      generation: ++generation,
      scope,
      available,
      // Native menus are generated from the Command registry: placement, state title, and effective bindings.
      menu: DESKTOP_COMMAND_IDS.map((action, index) => ({
        action,
        menu: desktopMenuOf(action),
        title: titles[index] ?? action,
        labels: [...actions.labels(action)],
      })),
    };
    state = next;
    return next;
  }

  function publish() {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (disposed) return;
      const next = readState();
      if (published === next.generation) return;
      published = next.generation;
      // Host rejects IPC from a previous document during close or reload.
      void host.sync(next).catch(() => undefined);
    });
  }

  function updateLayout(next: ReadonlyMap<string, string> | undefined) {
    const signature = next ? JSON.stringify([...next].sort(([a], [b]) => a.localeCompare(b))) : "";
    if (signature === layoutSignature) return;
    layoutSignature = signature;
    layout = next;
    if (next?.size && refutedSidebarLayout !== signature) refutedSidebarLayout = undefined;
    updateConfirmed();
  }

  function updateConfirmed() {
    const characters = new Set(
      Array.from(layout?.values() ?? [], desktopLayoutCharacter).filter(
        (value) => value !== undefined,
      ),
    );
    confirmed = new Set(
      DESKTOP_COMMAND_IDS.filter(
        (id) =>
          (id !== "toggle-sidebar" || refutedSidebarLayout !== layoutSignature) &&
          desktopShortcutLayoutConfirmed(id, platform, characters),
      ),
    );
    actions.layoutChanged(confirmed, layout);
    publish();
  }

  const stopLayout = subscribeKeyboardLayout(() => updateLayout(getKeyboardLayout()));

  const stopActions = actions.subscribe(() => {
    bindingsChanged = true;
    publish();
  });
  const stopCommands = host.onCommand((raw) => {
    const parsed = desktopShortcutCommandSchema.safeParse(raw);
    if (!parsed.success) return;
    const command = parsed.data;
    if (command.document !== documentId || command.request <= request) return;
    request = command.request;
    const current = readState();
    const stale =
      command.generation !== current.generation &&
      (!terminalView?.has(command.action) ||
        command.generation < firstGenerationForFocus ||
        command.generation > current.generation);
    // Independent menu changes can race an action on the same terminal view.
    const outcome = stale
      ? "stale"
      : !current.available.includes(command.action) || actions.isComposing()
        ? "unavailable"
        : actions.run(command.action);
    publish();
    void host.result({ ...command, outcome }).catch(() => undefined);
  });

  // Terminal viewport input markers commit after DOM focus events, so menu refresh cannot rely on missing layout events.
  const scopeChanges = new MutationObserver((records) => {
    const active = document.activeElement;
    if (active && records.some(({ target }) => target.contains(active))) publish();
  });
  scopeChanges.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-terminal-input-active", "inert", "hidden"],
    subtree: true,
  });

  document.addEventListener("focusin", publish);
  document.addEventListener("focusout", publish);
  document.addEventListener("visibilitychange", publish);
  window.addEventListener("focus", publish);
  window.addEventListener("blur", publish);
  publish();

  return {
    match(this: void, event: KeyboardEvent) {
      const press = {
        code: event.code,
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
      };
      const character = semanticCharacter(layout, event, platform);
      const mapped = desktopLayoutCharacter(layout?.get(event.code) ?? "");
      const delivered = desktopLayoutCharacter(event.key);
      const sidebarChord = resolveDesktopShortcut({ ...press, character: "b" }, platform, [
        "toggle-sidebar",
      ]);
      if (sidebarChord && mapped === "b" && delivered) {
        // Only update confirmation from actual key press evidence. Periodic readbacks of the same candidate table do not change the verdict.
        const refuted = delivered === "b" ? undefined : layoutSignature;
        if (refuted !== refutedSidebarLayout) {
          refutedSidebarLayout = refuted;
          updateConfirmed();
        }
      }
      const current = readState();
      const palette = current.scope === "local" && current.available.some(isPaletteEntry);
      const scope = palette ? "workbench" : current.scope;
      const bindingPress = { ...press, character };
      const output =
        scope === "workbench" &&
        !palette &&
        event.target instanceof Element &&
        actions.isTerminalOutput(event.target);
      return {
        action:
          (scope === "terminal" || scope === "workbench") &&
          !activatesFocusedControl(event) &&
          !(palette && paletteUsesKey(event))
            ? (actions.match(bindingPress, scope, palette) ??
              (output ? actions.match(bindingPress, "terminal", false, true) : undefined))
            : undefined,
        systemCopy:
          platform === "macos" &&
          (current.scope === "terminal" || output) &&
          resolveDesktopShortcut({ ...press, character: delivered }, platform, ["copy"]) === "copy",
        forwardSidebar:
          actions.passes(bindingPress) ||
          (platform === "macos" &&
            current.scope === "terminal" &&
            !!sidebarChord &&
            delivered !== undefined &&
            // When the candidate key conflicts with another Latin letter, leave the actual host chord to the system.
            (delivered === "b" ||
              (mapped === "b" &&
                /^\p{Letter}$/u.test(delivered) &&
                !/^\p{Script=Latin}$/u.test(delivered)))),
      };
    },
    stop() {
      disposed = true;
      stopActions();
      stopCommands();
      scopeChanges.disconnect();
      document.removeEventListener("focusin", publish);
      document.removeEventListener("focusout", publish);
      document.removeEventListener("visibilitychange", publish);
      window.removeEventListener("focus", publish);
      window.removeEventListener("blur", publish);
      stopLayout();
    },
  };
}
