import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Skeleton } from "../../ui/index.ts";
import {
  useRightRailHost,
  useRightRailPhase,
  useShellMotionController,
} from "../workbench/desk-shell.tsx";
import { useBotHomeRailOpen } from "../workbench/right-rail-state.ts";
import { BOT_HOME_CARD_CLASS } from "./bot-home-panel.tsx";

/** Lightweight flat skeleton portaled into the right rail while switching Bots with Bot home open. */
export function BotHomeRailSkeleton() {
  return (
    <aside
      data-slot="bot-home-skeleton"
      aria-label="Loading Bot home"
      aria-busy="true"
      className="workbench-right-rail-surface bot-home-surface"
    >
      <div aria-hidden="true" className="bot-home-rail-header" />
      <div className={BOT_HOME_CARD_CLASS}>
        <div className="flex flex-col items-center gap-2 px-3 pt-5 pb-4">
          <Skeleton className="size-16 rounded-capsule" />
          <Skeleton className="h-5 w-24 rounded-capsule" />
          <Skeleton className="h-3.5 w-40 rounded-capsule" />
          <Skeleton className="mt-2 h-8 w-40 rounded-capsule" />
        </div>
        <div className="flex flex-col gap-3 pt-1 pr-3 pb-2 pl-3">
          <Skeleton className="h-24 w-full rounded-card" />
          <Skeleton className="h-24 w-full rounded-card" />
        </div>
      </div>
    </aside>
  );
}

/**
 * Coordinates Bot home right-rail open state, lazy per-Bot mount hibernation, and Settings mode reset
 * across both collapse and Bot switches (Bot A -> Bot B -> Bot A always lands on Home).
 */
export function useBotHomeRightRailState(botId: string) {
  const { open, setOpen, toggle } = useBotHomeRailOpen();
  const rightRailPhase = useRightRailPhase();
  const insideDeskShell = useShellMotionController() !== null;
  const [settingsBotId, setSettingsBotId] = useState<string | null>(null);
  if (
    settingsBotId !== null &&
    (settingsBotId !== botId || (!open && rightRailPhase === "collapsed"))
  ) {
    setSettingsBotId(null);
  }
  const settingsOpen = settingsBotId === botId;
  function setSettingsOpen(next: boolean) {
    setSettingsBotId(next ? botId : null);
  }

  const [mountedHomeBotId, setMountedHomeBotId] = useState<string | null>(() =>
    open ? botId : null,
  );
  if (open && mountedHomeBotId !== botId) {
    setMountedHomeBotId(botId);
  }

  function toggleHome() {
    if (!open) setSettingsOpen(false);
    toggle();
  }

  function openSettings() {
    setSettingsOpen(true);
    setOpen(true);
  }

  return {
    open,
    insideDeskShell,
    settingsOpen,
    setSettingsOpen,
    shouldMountPanel: open || mountedHomeBotId === botId,
    toggleHome,
    openSettings,
  };
}

/** Portals Bot home (or its loading skeleton) into the DeskShell right-rail host, falling back inline standalone. */
export function BotHomeRightRailPortal({
  open,
  insideDeskShell,
  loading = false,
  children,
}: {
  readonly open: boolean;
  readonly insideDeskShell: boolean;
  readonly loading?: boolean | undefined;
  readonly children?: ReactNode;
}) {
  const rightRailHost = useRightRailHost();
  if (loading) {
    return open && rightRailHost ? createPortal(<BotHomeRailSkeleton />, rightRailHost) : null;
  }
  if (!children) return null;
  if (rightRailHost) return createPortal(children, rightRailHost);
  return !insideDeskShell && open ? children : null;
}
