import { type Accessor, computed, Text, View } from "nsh";
import { SigoUpdater, type UpdaterSnapshot } from "sigo-native";

import { type UpdaterVisualTokens, updaterVisualTokens } from "./tokens.ts";

export interface UpdatePromptsProps {
  readonly snapshot: Accessor<UpdaterSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
  readonly showSettings?: boolean | Accessor<boolean>;
}

/**
 * Native NSH update prompts aligned with DeskUpdateComplete, DeskSettingsGeneral (view=updateReady),
 * and DeskComputerOffline (state=updateDesktop) design boards.
 */
export function UpdatePrompts(props: UpdatePromptsProps) {
  const tokens = computed(() => {
    const scheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return updaterVisualTokens(scheme ?? "dark");
  });
  const showSettings = computed(() => {
    if (typeof props.showSettings === "function") return props.showSettings();
    return props.showSettings ?? true;
  });

  return (
    <View testID="desktop-updater-slot">
      {() => {
        const snap = props.snapshot();
        const includeSettings = showSettings();
        const showToast = !snap.bannerRequired && snap.toastVisible;
        const showComplete = snap.state === "updateComplete";
        if (
          !includeSettings &&
          !snap.bannerRequired &&
          !snap.restarting &&
          !showComplete &&
          !showToast
        ) {
          return null;
        }
        const t = tokens();
        return (
          <View testID="desktop-updater-root" class="flex-col gap-3 p-3">
            {snap.bannerRequired ? <MinimumVersionBanner snap={snap} tokens={t} /> : null}
            {snap.restarting ? (
              <View
                testID="desktop-updater-restarting"
                role="status"
                class="rounded-md p-3"
                style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
              >
                <Text style={{ color: t.fg }}>Restarting to update Sigo...</Text>
              </View>
            ) : null}
            {showComplete ? <UpdateCompleteBanner snap={snap} tokens={t} /> : null}
            {showToast ? <UpdateAvailableToast snap={snap} tokens={t} /> : null}
            {includeSettings ? <GeneralUpdatesSection snap={snap} tokens={t} /> : null}
          </View>
        );
      }}
    </View>
  );
}

interface UpdateSectionProps {
  readonly snap: UpdaterSnapshot;
  readonly tokens: UpdaterVisualTokens;
}

function MinimumVersionBanner(props: UpdateSectionProps) {
  const t = props.tokens;
  return (
    <View
      testID="desktop-updater-required-banner"
      role="region"
      class="flex-row items-center justify-between gap-3 rounded-md p-3"
      style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
    >
      <View class="flex-col gap-1">
        <Text testID="desktop-updater-required-title" class="font-semibold" style={{ color: t.fg }}>
          {`Update to Sigo v${props.snap.minimumVersion} required`}
        </Text>
        <Text style={{ color: t.fgMuted }}>Desktop needs an update to continue safely.</Text>
      </View>
      <View class="flex-row items-center gap-2">
        <View
          testID="desktop-updater-required-notes"
          role="button"
          class="rounded-full px-3 py-1"
          style={{ backgroundColor: t.fillRegular }}
          onPress={() => {
            void SigoUpdater.openReleaseNotes();
          }}
        >
          <Text style={{ color: t.fg }}>Release notes</Text>
        </View>
        <View
          testID="desktop-updater-required-download"
          role="button"
          class="rounded-full px-3 py-1"
          style={{ backgroundColor: t.fillSelected }}
          onPress={() => {
            void SigoUpdater.openDownloadUrl();
          }}
        >
          <Text style={{ color: t.fg }}>Download update</Text>
        </View>
      </View>
    </View>
  );
}

function UpdateCompleteBanner(props: UpdateSectionProps) {
  const t = props.tokens;
  return (
    <View
      testID="desktop-updater-complete"
      role="status"
      class="flex-row items-center justify-between gap-3 rounded-md p-3"
      style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
    >
      <View class="flex-col gap-1">
        <Text testID="desktop-updater-complete-title" class="font-semibold" style={{ color: t.fg }}>
          {`Updated to ${props.snap.currentVersion}`}
        </Text>
        <View
          testID="desktop-updater-complete-notes"
          role="button"
          class="rounded-full px-3 py-1"
          style={{ backgroundColor: t.fillRegular }}
          onPress={() => {
            void SigoUpdater.openReleaseNotes();
          }}
        >
          <Text style={{ color: t.fg }}>Release notes</Text>
        </View>
      </View>
      <View
        testID="desktop-updater-complete-close"
        role="button"
        class="rounded-md px-2 py-1"
        style={{ backgroundColor: t.fillRegular }}
        onPress={() => {
          void SigoUpdater.clearUpdateComplete();
        }}
      >
        <Text style={{ color: t.fgMuted }}>Close notification</Text>
      </View>
    </View>
  );
}

function UpdateAvailableToast(props: UpdateSectionProps) {
  const t = props.tokens;
  const isReady = props.snap.state === "readyToRestart";
  return (
    <View
      testID="desktop-updater-toast"
      role="status"
      class="flex-row items-center justify-between gap-3 rounded-md p-3"
      style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
    >
      <Text testID="desktop-updater-toast-title" class="font-semibold" style={{ color: t.fg }}>
        {isReady
          ? `Version ${props.snap.availableVersion} is ready`
          : `Sigo v${props.snap.availableVersion} is available`}
      </Text>
      <View class="flex-row items-center gap-2">
        <View
          testID="desktop-updater-toast-primary"
          role="button"
          class="rounded-full px-3 py-1"
          style={{ backgroundColor: t.fillSelected }}
          onPress={() => {
            if (isReady) {
              void SigoUpdater.installAndRestart();
            } else {
              void SigoUpdater.downloadUpdate();
            }
          }}
        >
          <Text style={{ color: t.fg }}>{isReady ? "Restart to update" : "Download update"}</Text>
        </View>
        <View
          testID="desktop-updater-toast-later"
          role="button"
          class="rounded-full px-3 py-1"
          style={{ backgroundColor: t.fillRegular }}
          onPress={() => {
            void SigoUpdater.dismissUpdatePrompt();
          }}
        >
          <Text style={{ color: t.fgMuted }}>Later</Text>
        </View>
      </View>
    </View>
  );
}

function GeneralUpdatesSection(props: UpdateSectionProps) {
  const { snap, tokens: t } = props;
  return (
    <View
      testID="desktop-updater-settings"
      role="region"
      class="flex-col gap-2 rounded-md p-3"
      style={{ backgroundColor: t.surfaceCard, borderColor: t.lineHair, borderWidth: 1 }}
    >
      <Text class="font-semibold" style={{ color: t.fg }}>
        Updates
      </Text>

      {snap.state === "readyToRestart" ? (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text class="font-semibold" style={{ color: t.fg }}>
              {`Version ${snap.availableVersion} is ready`}
            </Text>
            <Text style={{ color: t.fgMuted }}>
              {`You have ${snap.currentVersion}. Running terminals stay untouched.`}
            </Text>
          </View>
          <View class="flex-row items-center gap-2">
            <View
              testID="desktop-updater-settings-notes"
              role="button"
              class="rounded-full px-3 py-1"
              style={{ backgroundColor: t.fillRegular }}
              onPress={() => {
                void SigoUpdater.openReleaseNotes();
              }}
            >
              <Text style={{ color: t.fg }}>Release notes</Text>
            </View>
            <View
              testID="desktop-updater-settings-restart"
              role="button"
              class="rounded-full px-3 py-1"
              style={{ backgroundColor: t.fillSelected }}
              onPress={() => {
                void SigoUpdater.installAndRestart();
              }}
            >
              <Text style={{ color: t.fg }}>Restart to update</Text>
            </View>
          </View>
        </View>
      ) : snap.state === "downloading" ? (
        <View class="flex-col gap-1">
          <Text testID="desktop-updater-progress" style={{ color: t.fgMuted }}>
            {`Downloading update (${snap.progressPercent}%)...`}
          </Text>
        </View>
      ) : snap.state === "available" ? (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text class="font-semibold" style={{ color: t.fg }}>
              {`Version ${snap.availableVersion} is available`}
            </Text>
            <Text style={{ color: t.fgMuted }}>{`Version ${snap.currentVersion}`}</Text>
          </View>
          <View class="flex-row items-center gap-2">
            <View
              testID="desktop-updater-settings-notes"
              role="button"
              class="rounded-full px-3 py-1"
              style={{ backgroundColor: t.fillRegular }}
              onPress={() => {
                void SigoUpdater.openReleaseNotes();
              }}
            >
              <Text style={{ color: t.fg }}>Release notes</Text>
            </View>
            <View
              testID="desktop-updater-settings-download"
              role="button"
              class="rounded-full px-3 py-1"
              style={{ backgroundColor: t.fillSelected }}
              onPress={() => {
                void SigoUpdater.downloadUpdate();
              }}
            >
              <Text style={{ color: t.fg }}>Download update</Text>
            </View>
          </View>
        </View>
      ) : (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text style={{ color: t.fg }}>{`Version ${snap.currentVersion}`}</Text>
            <Text style={{ color: t.fgMuted }}>
              {snap.state === "checking" ? "Checking for updates..." : "Sigo is up to date."}
            </Text>
          </View>
          <View
            testID="desktop-updater-settings-check"
            role="button"
            class="rounded-full px-3 py-1"
            style={{ backgroundColor: t.fillRegular }}
            onPress={() => {
              void SigoUpdater.checkForUpdates(true);
            }}
          >
            <Text style={{ color: t.fg }}>Check for updates</Text>
          </View>
        </View>
      )}

      {snap.errorMessage ? (
        <View testID="desktop-updater-error" role="alert">
          <Text style={{ color: t.danger }}>{snap.errorMessage}</Text>
        </View>
      ) : null}

      <View class="flex-row items-center justify-between gap-3">
        <View class="flex-col gap-1">
          <Text style={{ color: t.fg }}>Download updates automatically</Text>
          <Text style={{ color: t.fgMuted }}>Verified updates download in the background</Text>
        </View>
        <View
          testID="desktop-updater-auto-toggle"
          role="switch"
          class="rounded-full px-3 py-1"
          style={{ backgroundColor: snap.autoCheck ? t.fillSelected : t.fillRegular }}
          onPress={() => {
            void SigoUpdater.setAutoCheckPreference(!snap.autoCheck);
          }}
        >
          <Text style={{ color: t.fg }}>{snap.autoCheck ? "On" : "Off"}</Text>
        </View>
      </View>
    </View>
  );
}
