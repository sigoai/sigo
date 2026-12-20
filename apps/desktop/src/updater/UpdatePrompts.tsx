import { type Accessor, computed, Text, View } from "nsh";
import { SigoUpdater, type UpdaterSnapshot } from "sigo-native";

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
        return (
          <View testID="desktop-updater-root" class="flex-col gap-3 p-3">
            {snap.bannerRequired ? <MinimumVersionBanner snap={snap} /> : null}
            {snap.restarting ? (
              <View
                testID="desktop-updater-restarting"
                role="status"
                class="rounded-md border border-line-hair bg-surface-card p-3"
              >
                <Text class="text-fg">Restarting to update Sigo...</Text>
              </View>
            ) : null}
            {showComplete ? <UpdateCompleteBanner snap={snap} /> : null}
            {showToast ? <UpdateAvailableToast snap={snap} /> : null}
            {includeSettings ? <GeneralUpdatesSection snap={snap} /> : null}
          </View>
        );
      }}
    </View>
  );
}

interface UpdateSectionProps {
  readonly snap: UpdaterSnapshot;
}

function MinimumVersionBanner(props: UpdateSectionProps) {
  return (
    <View
      testID="desktop-updater-required-banner"
      role="region"
      class="flex-row items-center justify-between gap-3 rounded-md border border-line-hair bg-surface-card p-3"
    >
      <View class="flex-col gap-1">
        <Text testID="desktop-updater-required-title" class="font-semibold text-fg">
          {`Update to Sigo v${props.snap.minimumVersion} required`}
        </Text>
        <Text class="text-fg-muted">Desktop needs an update to continue safely.</Text>
      </View>
      <View class="flex-row items-center gap-2">
        <View
          testID="desktop-updater-required-notes"
          role="button"
          class="rounded-full bg-fill-regular px-3 py-1"
          onPress={() => {
            void SigoUpdater.openReleaseNotes();
          }}
        >
          <Text class="text-fg">Release notes</Text>
        </View>
        <View
          testID="desktop-updater-required-download"
          role="button"
          class="rounded-full bg-fill-selected px-3 py-1"
          onPress={() => {
            void SigoUpdater.openDownloadUrl();
          }}
        >
          <Text class="text-fg">Download update</Text>
        </View>
      </View>
    </View>
  );
}

function UpdateCompleteBanner(props: UpdateSectionProps) {
  return (
    <View
      testID="desktop-updater-complete"
      role="status"
      class="flex-row items-center justify-between gap-3 rounded-md border border-line-hair bg-surface-card p-3"
    >
      <View class="flex-col gap-1">
        <Text testID="desktop-updater-complete-title" class="font-semibold text-fg">
          {`Updated to ${props.snap.currentVersion}`}
        </Text>
        <View
          testID="desktop-updater-complete-notes"
          role="button"
          class="rounded-full bg-fill-regular px-3 py-1"
          onPress={() => {
            void SigoUpdater.openReleaseNotes();
          }}
        >
          <Text class="text-fg">Release notes</Text>
        </View>
      </View>
      <View
        testID="desktop-updater-complete-close"
        role="button"
        class="rounded-md bg-fill-regular px-2 py-1"
        onPress={() => {
          void SigoUpdater.clearUpdateComplete();
        }}
      >
        <Text class="text-fg-muted">Close notification</Text>
      </View>
    </View>
  );
}

function UpdateAvailableToast(props: UpdateSectionProps) {
  const isReady = props.snap.state === "readyToRestart";
  return (
    <View
      testID="desktop-updater-toast"
      role="status"
      class="flex-row items-center justify-between gap-3 rounded-md border border-line-hair bg-surface-card p-3"
    >
      <Text testID="desktop-updater-toast-title" class="font-semibold text-fg">
        {isReady
          ? `Version ${props.snap.availableVersion} is ready`
          : `Sigo v${props.snap.availableVersion} is available`}
      </Text>
      <View class="flex-row items-center gap-2">
        <View
          testID="desktop-updater-toast-primary"
          role="button"
          class="rounded-full bg-fill-selected px-3 py-1"
          onPress={() => {
            if (isReady) {
              void SigoUpdater.installAndRestart();
            } else {
              void SigoUpdater.downloadUpdate();
            }
          }}
        >
          <Text class="text-fg">{isReady ? "Restart to update" : "Download update"}</Text>
        </View>
        <View
          testID="desktop-updater-toast-later"
          role="button"
          class="rounded-full bg-fill-regular px-3 py-1"
          onPress={() => {
            void SigoUpdater.dismissUpdatePrompt();
          }}
        >
          <Text class="text-fg-muted">Later</Text>
        </View>
      </View>
    </View>
  );
}

function GeneralUpdatesSection(props: UpdateSectionProps) {
  const snap = props.snap;
  return (
    <View
      testID="desktop-updater-settings"
      role="region"
      class="flex-col gap-2 rounded-md border border-line-hair bg-surface-card p-3"
    >
      <Text class="font-semibold text-fg">Updates</Text>

      {snap.state === "readyToRestart" ? (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text class="font-semibold text-fg">
              {`Version ${snap.availableVersion} is ready`}
            </Text>
            <Text class="text-fg-muted">
              {`You have ${snap.currentVersion}. Running terminals stay untouched.`}
            </Text>
          </View>
          <View class="flex-row items-center gap-2">
            <View
              testID="desktop-updater-settings-notes"
              role="button"
              class="rounded-full bg-fill-regular px-3 py-1"
              onPress={() => {
                void SigoUpdater.openReleaseNotes();
              }}
            >
              <Text class="text-fg">Release notes</Text>
            </View>
            <View
              testID="desktop-updater-settings-restart"
              role="button"
              class="rounded-full bg-fill-selected px-3 py-1"
              onPress={() => {
                void SigoUpdater.installAndRestart();
              }}
            >
              <Text class="text-fg">Restart to update</Text>
            </View>
          </View>
        </View>
      ) : snap.state === "downloading" ? (
        <View class="flex-col gap-1">
          <Text testID="desktop-updater-progress" class="text-fg-muted">
            {`Downloading update (${snap.progressPercent}%)...`}
          </Text>
        </View>
      ) : snap.state === "available" ? (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text class="font-semibold text-fg">
              {`Version ${snap.availableVersion} is available`}
            </Text>
            <Text class="text-fg-muted">{`Version ${snap.currentVersion}`}</Text>
          </View>
          <View class="flex-row items-center gap-2">
            <View
              testID="desktop-updater-settings-notes"
              role="button"
              class="rounded-full bg-fill-regular px-3 py-1"
              onPress={() => {
                void SigoUpdater.openReleaseNotes();
              }}
            >
              <Text class="text-fg">Release notes</Text>
            </View>
            <View
              testID="desktop-updater-settings-download"
              role="button"
              class="rounded-full bg-fill-selected px-3 py-1"
              onPress={() => {
                void SigoUpdater.downloadUpdate();
              }}
            >
              <Text class="text-fg">Download update</Text>
            </View>
          </View>
        </View>
      ) : (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text class="text-fg">{`Version ${snap.currentVersion}`}</Text>
            <Text class="text-fg-muted">
              {snap.state === "checking" ? "Checking for updates..." : "Sigo is up to date."}
            </Text>
          </View>
          <View
            testID="desktop-updater-settings-check"
            role="button"
            class="rounded-full bg-fill-regular px-3 py-1"
            onPress={() => {
              void SigoUpdater.checkForUpdates(true);
            }}
          >
            <Text class="text-fg">Check for updates</Text>
          </View>
        </View>
      )}

      {snap.errorMessage ? (
        <View testID="desktop-updater-error" role="alert">
          <Text class="text-danger">{snap.errorMessage}</Text>
        </View>
      ) : null}

      <View class="flex-row items-center justify-between gap-3">
        <View class="flex-col gap-1">
          <Text class="text-fg">Download updates automatically</Text>
          <Text class="text-fg-muted">Verified updates download in the background</Text>
        </View>
        <View
          testID="desktop-updater-auto-toggle"
          role="switch"
          class={`rounded-full px-3 py-1 ${snap.autoCheck ? "bg-fill-selected" : "bg-fill-regular"}`}
          onPress={() => {
            void SigoUpdater.setAutoCheckPreference(!snap.autoCheck);
          }}
        >
          <Text class="text-fg">{snap.autoCheck ? "On" : "Off"}</Text>
        </View>
      </View>
    </View>
  );
}
