import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Bot, Keyboard, MonitorSmartphone, Plug, SlidersHorizontal, Sun } from "lucide-react";
import { useRef } from "react";

import { cn, Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { AccessTokensSection } from "../access-tokens/access-tokens-section.tsx";
import { useAccessTokensAvailable } from "../access-tokens/use-access-tokens.ts";
import { AccountAvatar } from "../account/account-chrome.tsx";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope, useAccountSignIn } from "../account/account-transport.ts";
import { ComputersSettings } from "../computers/computers-settings.tsx";
import { ConnectorsSettingsPage } from "../connectors/settings/connectors-settings-page.tsx";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useOptionalEnvironmentContext } from "../environment/environment-context.ts";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { isComposingKey, useShortcut } from "../keyboard/shortcuts.ts";
import { useOverlayFocus } from "../shell/focus-return-context.ts";
import { DesktopAppearance } from "./desktop-appearance.tsx";
import { KeyboardSettings } from "./keyboard-settings.tsx";
import { ModelsSettingsPage } from "./models-settings-page.tsx";
import { PlanAndUsagePanel } from "./plan-and-usage.tsx";
import { SettingsBody, SettingsHeader } from "./settings-header.tsx";
import {
  closeSettingsLink,
  resolveSection,
  SETTINGS_SECTION_LABELS,
  settingsLink,
  settingsParamSchema,
  settingsSections,
  type SettingsSection,
} from "./settings-links.ts";
import { SignInMethods, SignInSuggestion } from "./sign-in-methods.tsx";
import { useSettingsLink } from "./use-settings-link.ts";
import { WebSettingsAccount } from "./web-settings-account.tsx";

const icons = {
  general: SlidersHorizontal,
  appearance: Sun,
  keyboard: Keyboard,
  devices: MonitorSmartphone,
  models: Bot,
  connectors: Plug,
};

function navClass(active: boolean) {
  return cn(
    "flex h-7.5 flex-none items-center gap-2 rounded-row px-2 text-body no-underline",
    active ? "bg-fill-selected text-fg" : "text-fg-muted hover:bg-fill-hover",
  );
}

/** The account stays selected on its three subpages. Pending requests belong to Devices. */
export function DeskSettingsNav({
  section,
  sections,
}: {
  section: SettingsSection;
  sections: readonly SettingsSection[];
}) {
  const { service } = useAccountScope();
  const user = useBrowserAccountSession(service).data?.user;
  const { devices } = useAccountInbox();
  const accountActive = ["account", "methods", "plan", "tokens"].includes(section);
  const name = user?.name.trim() || user?.email || "Account";
  return (
    <nav
      aria-label="Settings"
      className="flex min-h-0 flex-1 gap-0.5 max-sm:overflow-x-auto max-sm:px-3 max-sm:pb-2 sm:flex-col sm:px-2.5"
    >
      {sections.map((item) => {
        if (item === "account") {
          return (
            <Link
              key={item}
              {...settingsLink(item, true)}
              data-slot="settings-account-card"
              aria-current={accountActive ? "page" : undefined}
              className={cn(navClass(accountActive), "sm:mt-auto")}
            >
              <AccountAvatar name={name} image={user?.image} size="xs" />
              <span className="truncate">{name}</span>
            </Link>
          );
        }
        if (item === "plan" || item === "tokens" || item === "methods") return null;
        const Icon = icons[item];
        return (
          <Link
            key={item}
            {...settingsLink(item, true)}
            aria-current={item === section ? "page" : undefined}
            className={navClass(item === section)}
          >
            <Icon className="size-4" aria-hidden="true" />
            {SETTINGS_SECTION_LABELS[item]}
            {item === "devices" && devices.length > 0 && (
              <span
                role="img"
                aria-label="A device waits for you"
                data-slot="notice-dot"
                className="ml-auto size-1.5 flex-none rounded-capsule bg-status-attention"
              />
            )}
          </Link>
        );
      })}
    </nav>
  );
}

function SectionBody({ section }: { section: SettingsSection }) {
  const { service } = useAccountScope();
  const hasEnvironment = useOptionalEnvironmentContext() !== undefined;
  if (section === "appearance") return <DesktopAppearance />;
  if (section === "keyboard") return <KeyboardSettings />;
  if (section === "plan") return <PlanAndUsagePanel />;
  if (section === "models" && hasEnvironment) return <ModelsSettingsPage />;
  if (section === "connectors" && service) return <ConnectorsSettingsPage service={service} />;
  if (section === "tokens") return <AccessTokensSection />;
  if (service && section === "methods") return <SignInMethods service={service} />;
  if (section === "models")
    return <p className="text-body text-fg-muted">Open a computer to manage its models.</p>;
  return (
    <p className="text-body text-fg-muted">
      No account service selected. Open Sigo from your service link.
    </p>
  );
}

/**
 * Settings dialog. Section comes from the URL; sections unsupported in the current shell (e.g. "General"
 * on hosted Web) fall back to the default section. Works both inside EnvironmentContext and on `/` account home.
 */
export function SettingsDialog() {
  const desktopHost = useDesktopHost();
  // Decision 0158: under host: "desktop", Settings is 100% native in NSH; hide Web Settings.
  if (desktopHost) return null;
  return <BrowserSettingsDialog />;
}

function BrowserSettingsDialog() {
  // Root route already validated `settings`; under non-strict mode its type is a union across route searches, so narrow it again.
  const requested = settingsParamSchema.parse(
    useSearch({ strict: false, select: (search) => search.settings }),
  );
  const environment = useOptionalEnvironmentContext();
  const host = environment?.host ?? false;
  const local = environment?.localEnvironmentId !== undefined;
  const navigate = useNavigate();
  const { devices } = useAccountInbox();
  const settings = useSettingsLink(devices.length > 0 ? "devices" : undefined);
  const keyboard = useSettingsLink("keyboard");
  const tokens = useAccessTokensAvailable();
  const signedIn = useAccountSignIn().kind !== "signed_out";
  const section = requested && resolveSection(requested, { host, local, tokens, signedIn });
  useShortcut("settings", () => void navigate(settings));
  useShortcut("keyboard-settings", () => void navigate(keyboard));
  if (!section) return <SignInSuggestion />;
  const sections = settingsSections({ local, signedIn });
  return <OpenSettingsDialog section={section} sections={sections} />;
}

function OpenSettingsDialog({
  section,
  sections,
}: {
  section: SettingsSection;
  sections: readonly SettingsSection[];
}) {
  const navigate = useNavigate();
  const { captureFocus, restoreFocus } = useOverlayFocus();
  const { service } = useAccountScope();
  const insideAccount = section === "methods" || section === "tokens" || section === "plan";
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
        // A lighter scrim, so Settings reads as a panel over the work rather than a takeover (decision 0164).
        overlayClassName="bg-fill-scrim/40"
        className={cn(
          "flex gap-0 overflow-hidden border-0 bg-surface-pane p-0",
          "max-sm:top-0 max-sm:flex-col max-sm:rounded-none",
          "sm:h-140 sm:max-h-[calc(100dvh-4rem)] sm:max-w-190 sm:rounded-card",
        )}
      >
        <aside className="flex flex-none flex-col max-sm:pt-4 sm:w-43 sm:border-r sm:border-line sm:pb-3.5">
          <DialogTitle className="flex h-13 items-center px-4.5 text-body font-normal text-fg-subtle">
            Settings
          </DialogTitle>
          <DeskSettingsNav section={section} sections={sections} />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {section === "devices" && service ? (
            <ComputersSettings service={service} />
          ) : section === "account" && service ? (
            <WebSettingsAccount service={service} />
          ) : (
            <>
              <SettingsHeader
                title={SETTINGS_SECTION_LABELS[section]}
                back={
                  insideAccount
                    ? {
                        name: "Account",
                        onClick: () => void navigate(settingsLink("account", true)),
                      }
                    : undefined
                }
              />
              <SettingsBody key={section}>
                <SectionBody section={section} />
              </SettingsBody>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
