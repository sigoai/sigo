import { shouldShowPlanBadge } from "@sigo/cloud-environments/headless";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useRef } from "react";

import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  SettingsPage,
} from "../../ui/index.ts";
import { AccessTokensSection } from "../access-tokens/access-tokens-section.tsx";
import { useAccessTokensAvailable } from "../access-tokens/use-access-tokens.ts";
import { PlaceholderUserIcon } from "../account/account-chrome.tsx";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { useDegradedModules } from "../desktop/daemon-state.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { formatPendingDeviceNotices, useDeviceNoticeCount } from "../devices/desktop-devices.tsx";
import { useNewDevices } from "../devices/use-devices.ts";
import { isComposingKey, useShortcut } from "../workbench/shortcuts.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { useWorkbenchOverlays } from "../workbench/workbench-overlays.tsx";
import { AccountSections } from "./desktop-account-settings.tsx";
import { DesktopAppearance } from "./desktop-appearance.tsx";
import { DesktopGeneral } from "./desktop-general.tsx";
import { KeyboardSettings } from "./keyboard-settings.tsx";
import { ModelsSettingsPage } from "./models-settings-page.tsx";
import { PlanAndUsagePanel } from "./plan-and-usage.tsx";
import {
  closeSettingsLink,
  COMPUTER_NOTICE,
  resolveSection,
  SETTINGS_SECTION_LABELS,
  settingsLink,
  settingsParamSchema,
  settingsSections,
  type SettingsSection,
} from "./settings-links.ts";
import { useSettingsLink } from "./use-settings-link.ts";
import { WebSettingsAccount } from "./web-settings-account.tsx";

// Settings dialog: overlays the workbench with section navigation on the left and the active section on the right;
// open state and active section are driven by the `settings` query param (see settings-links.ts). Shared across
// desktop and Web; on narrow viewports it fills the screen with a top navigation bar. Changes apply immediately with no Save button.

function CloseIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function useSettingsAccountCard(): { signedIn: boolean; name: string; planBadge?: string } {
  const { host, service } = useWorkbench();
  const desktopAccount = useDesktopAccount();
  const browserSession = useBrowserAccountSession(host ? undefined : service);
  const cloudUsage = useCloudUsage();
  const planBadge = shouldShowPlanBadge({
    signedIn: cloudUsage.signedIn,
    cloudUsage: cloudUsage.data,
  });
  if (host) {
    if (desktopAccount.data?.kind === "signed_in") {
      const name =
        desktopAccount.data.account.name.trim() || desktopAccount.data.account.email || "Account";
      return { signedIn: true, name, ...(planBadge && { planBadge }) };
    }
    return { signedIn: false, name: "Not signed in" };
  }
  const user = browserSession.data?.user;
  if (user) {
    const name = user.name.trim() || user.email || "Account";
    return { signedIn: true, name, ...(planBadge && { planBadge }) };
  }
  return { signedIn: false, name: "Not signed in" };
}

/**
 * Settings navigation (DeskSettingsNav): top account card (decisions 0069 / 0080) opening Account and devices,
 * followed by one row per remaining section with `aria-current="page"` on the active item.
 * Switching sections replaces the current history entry so Back closes the dialog directly without cycling through sections.
 */
export function DeskSettingsNav({
  section,
  sections,
  noticeCount = 0,
  computerNotice = false,
}: {
  section: SettingsSection;
  sections: readonly SettingsSection[];
  /** Pending device notices (unconfirmed new devices and approval requests) shown on the top Account card. */
  noticeCount?: number;
  /** A degraded module of this computer, shown on the General row. */
  computerNotice?: boolean;
}) {
  const accountCard = useSettingsAccountCard();
  const hasAccount = sections.includes("account");
  const navSections = sections.filter((item) => item !== "account");
  const accountActive = section === "account";
  const initial = accountCard.name.slice(0, 1).toUpperCase();
  return (
    <nav
      aria-label="Settings"
      className="flex gap-0.5 max-sm:overflow-x-auto max-sm:px-3 max-sm:pb-2 sm:flex-col sm:px-2"
    >
      {hasAccount && (
        <Link
          {...settingsLink("account", true)}
          data-slot="settings-account-card"
          {...(accountActive && { "aria-current": "page" as const })}
          className={cn(
            "flex h-11.5 flex-none items-center gap-2.5 rounded-row pr-2.5 pl-2 text-body text-fg! no-underline transition-colors sm:mb-2",
            accountActive ? "bg-fill-selected" : "bg-fill-faint hover:bg-fill-hover",
          )}
        >
          <span
            aria-hidden="true"
            className="relative grid size-7 flex-none place-items-center rounded-capsule bg-fill-strong text-label font-semibold text-fg"
          >
            {accountCard.signedIn ? (
              initial
            ) : (
              <PlaceholderUserIcon size={14} strokeWidth={1.4} className="text-fg-muted" />
            )}
            {noticeCount > 0 && (
              <span
                aria-hidden="true"
                data-slot="notice-dot"
                className="absolute -top-0.5 -right-0.5 size-2 rounded-capsule bg-status-attention"
              />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold">{accountCard.name}</span>{" "}
            <span className="text-caption text-fg-subtle">Account</span>
            {noticeCount > 0 && (
              <span className="sr-only">, {formatPendingDeviceNotices(noticeCount)}</span>
            )}
          </span>
          {accountCard.signedIn && accountCard.planBadge && (
            <span
              data-slot="account-plan-badge"
              className={cn(
                "inline-flex h-4.5 flex-none items-center rounded-capsule px-1.75 text-caption font-semibold",
                accountCard.planBadge === "Free"
                  ? "bg-fill-strong text-fg-muted"
                  : "bg-accent-dim text-accent",
              )}
            >
              {accountCard.planBadge}
            </span>
          )}
        </Link>
      )}
      {navSections.map((item) => (
        <Link
          aria-label={
            item === "general" && computerNotice
              ? `${SETTINGS_SECTION_LABELS[item]}, ${COMPUTER_NOTICE}`
              : undefined
          }
          key={item}
          {...settingsLink(item, true)}
          {...(item === section && { "aria-current": "page" as const })}
          className={cn(
            "flex h-7.5 flex-none items-center rounded-row px-2.5 text-body",
            item === section
              ? "bg-fill-selected font-medium text-fg"
              : "text-fg-muted hover:bg-fill-hover",
          )}
        >
          {SETTINGS_SECTION_LABELS[item]}
          {item === "general" && computerNotice && (
            <span
              aria-hidden="true"
              data-slot="notice-dot"
              className="ml-auto size-2 flex-none rounded-capsule bg-status-attention max-sm:ml-2"
            />
          )}
        </Link>
      ))}
    </nav>
  );
}

/** Desktop Account and devices body: Computers and Devices sections stay hidden until signed in (decision 0080). */
// AccountSections draws Account, Devices that can access this computer, then My computers (decision 0159)
function DesktopAccountSectionBody() {
  return <AccountSections />;
}

function SectionBody({ section }: { section: SettingsSection }) {
  const { host, localEnvironmentId, service } = useWorkbench();
  if (section === "general") return <DesktopGeneral />;
  if (section === "appearance") return <DesktopAppearance />;
  if (section === "keyboard") return <KeyboardSettings />;
  if (section === "plan") return <PlanAndUsagePanel />;
  if (section === "models") return <ModelsSettingsPage />;
  if (section === "tokens") return <AccessTokensSection />;
  if (host) return <DesktopAccountSectionBody />;
  if (service) return <WebSettingsAccount service={service} />;
  return (
    <p className="text-body text-fg-muted">
      {localEnvironmentId === undefined
        ? "No account service selected. Open Sigo from your service link."
        : "No account service configured. This computer can only be used locally; other devices cannot connect through an account."}
    </p>
  );
}

/**
 * Workbench settings dialog. Section comes from the URL; sections unsupported in the current shell (e.g. "General"
 * on hosted Web) fall back to the default section. Must be mounted inside the workbench (within WorkbenchContext).
 */
export function SettingsDialog() {
  // Root route already validated `settings`; under non-strict mode its type is a union across route searches, so narrow it again.
  const requested = settingsParamSchema.parse(
    useSearch({ strict: false, select: (search) => search.settings }),
  );
  const { host, localEnvironmentId } = useWorkbench();
  const navigate = useNavigate();
  const settings = useSettingsLink();
  const keyboard = useSettingsLink("keyboard");
  const local = localEnvironmentId !== undefined;
  const tokens = useAccessTokensAvailable();
  const section = requested && resolveSection(requested, { host, local, tokens });
  useShortcut("settings", () => void navigate(settings));
  useShortcut("keyboard-settings", () => void navigate(keyboard));
  return (
    section && (
      <OpenSettingsDialog section={section} sections={settingsSections({ local, tokens })} />
    )
  );
}

function OpenSettingsDialog({
  section,
  sections,
}: {
  section: SettingsSection;
  sections: readonly SettingsSection[];
}) {
  const navigate = useNavigate();
  const { client } = useWorkbench();
  const { captureFocus, restoreFocus } = useWorkbenchOverlays();
  // Read cached Relay notices without starting a second poller; local owner notices share the owner-devices cache.
  const newDevices = useNewDevices(false);
  const deviceNotices = useDeviceNoticeCount();
  const computerNotice = useDegradedModules().length > 0;
  const webNoticeCount = newDevices.data
    ? newDevices.data.approvals.length + newDevices.data.devices.length
    : 0;
  const noticeCount = client.target.via === "relay" ? webNoticeCount : deviceNotices;
  // This instance spans one open session; switching sections keeps it mounted, while closing and reopening starts a new generation.
  const generation = useRef<number | undefined>(undefined);
  return (
    <Dialog
      open
      closeOnRouteChange={false}
      onOpenChange={(open) => {
        if (!open) void navigate(closeSettingsLink());
      }}
    >
      <DialogContent
        data-workbench-settings=""
        showCloseButton={false}
        onOpenAutoFocus={() => {
          const peek = document.querySelector<HTMLElement>(".terminal-peek");
          const peekFocus = peek?.querySelector<HTMLElement>("textarea:not(:disabled)") ?? peek;
          generation.current = captureFocus(peekFocus);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (generation.current !== undefined) restoreFocus(generation.current);
        }}
        onEscapeKeyDown={(event) => {
          if (
            isComposingKey(event) ||
            (event.target instanceof Element && event.target.closest("[data-shortcut-recorder]"))
          )
            event.preventDefault();
        }}
        aria-describedby={undefined}
        // A lighter scrim, so Settings reads as a panel over the work rather than a takeover (decision 0158).
        overlayClassName="bg-fill-scrim/55"
        className={cn(
          // DeskSettingsGeneral (decision 0158): 880 x 620, nav and content on one surface-pane; inherits DialogContent's elevation-modal + 0.5px line-hair ring.
          "flex gap-0 overflow-hidden border-0 bg-surface-pane p-0",
          "max-sm:top-0 max-sm:flex-col max-sm:rounded-none",
          "sm:h-155 sm:max-h-[calc(100dvh-4rem)] sm:max-w-220 sm:rounded-panel",
        )}
      >
        <aside className="flex flex-none flex-col gap-3 max-sm:pt-4 sm:w-50 sm:border-r sm:border-line-hair sm:pt-4.5 sm:pb-4">
          <DialogTitle className="px-4.5 text-body font-semibold text-fg-muted">
            Settings
          </DialogTitle>
          <DeskSettingsNav
            section={section}
            sections={sections}
            noticeCount={noticeCount}
            computerNotice={computerNotice}
          />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header
            data-slot="settings-header"
            className="flex flex-none items-center gap-3 pt-5 pr-3.5 pb-1 pl-8 max-sm:pl-4"
          >
            <h2 className="m-0 flex-1 text-xl leading-6.5 font-semibold tracking-[-0.01em]">
              {SETTINGS_SECTION_LABELS[section]}
            </h2>
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="small"
                iconOnly
                aria-label="Close settings"
                className="size-7 text-fg-subtle hover:text-fg"
              >
                <CloseIcon />
              </Button>
            </DialogClose>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <SettingsPage>
              <SectionBody section={section} />
            </SettingsPage>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
