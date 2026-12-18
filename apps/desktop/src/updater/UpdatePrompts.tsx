import { type Accessor, Text, View } from "nsh";
import { SigoUpdater, type UpdaterSnapshot } from "sigo-native";

export interface UpdatePromptsProps {
  readonly snapshot: Accessor<UpdaterSnapshot>;
}

/**
 * Native NSH update prompts aligned with DeskUpdateComplete, DeskSettingsGeneral (view=updateReady),
 * and DeskComputerOffline (state=updateDesktop) design boards.
 */
export function UpdatePrompts(props: UpdatePromptsProps) {
  return (
    <View testID="desktop-updater-root" class="flex-col gap-3 p-3">
      {() => {
        const snap = props.snapshot();
        if (snap.bannerRequired) {
          return <MinimumVersionBanner snap={snap} />;
        }
        return null;
      }}

      {() => {
        const snap = props.snapshot();
        if (snap.restarting) {
          return (
            <View testID="desktop-updater-restarting" role="status" class="rounded-md p-3">
              <Text>Restarting to update Sigo...</Text>
            </View>
          );
        }
        return null;
      }}

      {() => {
        const snap = props.snapshot();
        if (snap.state === "updateComplete") {
          return <UpdateCompleteBanner snap={snap} />;
        }
        return null;
      }}

      {() => {
        const snap = props.snapshot();
        if (!snap.bannerRequired && snap.toastVisible) {
          return <UpdateAvailableToast snap={snap} />;
        }
        return null;
      }}

      {() => {
        const snap = props.snapshot();
        return <GeneralUpdatesSection snap={snap} />;
      }}
    </View>
  );
}

function MinimumVersionBanner(props: { readonly snap: UpdaterSnapshot }) {
  return (
    <View
      testID="desktop-updater-required-banner"
      role="region"
      class="flex-row items-center justify-between gap-3 rounded-md p-3"
    >
      <View class="flex-col gap-1">
        <Text testID="desktop-updater-required-title" class="font-semibold">
          {`Update to Sigo v${props.snap.minimumVersion} required`}
        </Text>
        <Text>Desktop needs an update to continue safely.</Text>
      </View>
      <View class="flex-row items-center gap-2">
        <View
          testID="desktop-updater-required-notes"
          role="button"
          class="rounded-full px-3 py-1"
          onPress={() => {
            void SigoUpdater.openReleaseNotes();
          }}
        >
          <Text>Release notes</Text>
        </View>
        <View
          testID="desktop-updater-required-download"
          role="button"
          class="rounded-full px-3 py-1"
          onPress={() => {
            void SigoUpdater.openDownloadUrl();
          }}
        >
          <Text>Download update</Text>
        </View>
      </View>
    </View>
  );
}

function UpdateCompleteBanner(props: { readonly snap: UpdaterSnapshot }) {
  return (
    <View
      testID="desktop-updater-complete"
      role="status"
      class="flex-row items-center justify-between gap-3 rounded-md p-3"
    >
      <View class="flex-col gap-1">
        <Text testID="desktop-updater-complete-title" class="font-semibold">
          {`Updated to ${props.snap.currentVersion}`}
        </Text>
        <View
          testID="desktop-updater-complete-notes"
          role="button"
          class="rounded-full px-3 py-1"
          onPress={() => {
            void SigoUpdater.openReleaseNotes();
          }}
        >
          <Text>Release notes</Text>
        </View>
      </View>
      <View
        testID="desktop-updater-complete-close"
        role="button"
        class="rounded-md px-2 py-1"
        onPress={() => {
          void SigoUpdater.clearUpdateComplete();
        }}
      >
        <Text>Close notification</Text>
      </View>
    </View>
  );
}

function UpdateAvailableToast(props: { readonly snap: UpdaterSnapshot }) {
  const isReady = props.snap.state === "readyToRestart";
  return (
    <View
      testID="desktop-updater-toast"
      role="status"
      class="flex-row items-center justify-between gap-3 rounded-md p-3"
    >
      <Text testID="desktop-updater-toast-title" class="font-semibold">
        {isReady
          ? `Version ${props.snap.availableVersion} is ready`
          : `Sigo v${props.snap.availableVersion} is available`}
      </Text>
      <View class="flex-row items-center gap-2">
        <View
          testID="desktop-updater-toast-primary"
          role="button"
          class="rounded-full px-3 py-1"
          onPress={() => {
            if (isReady) {
              void SigoUpdater.installAndRestart();
            } else {
              void SigoUpdater.downloadUpdate();
            }
          }}
        >
          <Text>{isReady ? "Restart to update" : "Download update"}</Text>
        </View>
        <View
          testID="desktop-updater-toast-later"
          role="button"
          class="rounded-full px-3 py-1"
          onPress={() => {
            void SigoUpdater.dismissUpdatePrompt();
          }}
        >
          <Text>Later</Text>
        </View>
      </View>
    </View>
  );
}

function GeneralUpdatesSection(props: { readonly snap: UpdaterSnapshot }) {
  const { snap } = props;
  return (
    <View testID="desktop-updater-settings" role="region" class="flex-col gap-2 rounded-md p-3">
      <Text class="font-semibold">Updates</Text>

      {snap.state === "readyToRestart" ? (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text class="font-semibold">{`Version ${snap.availableVersion} is ready`}</Text>
            <Text>{`You have ${snap.currentVersion}. Running terminals stay untouched.`}</Text>
          </View>
          <View class="flex-row items-center gap-2">
            <View
              testID="desktop-updater-settings-notes"
              role="button"
              class="rounded-full px-3 py-1"
              onPress={() => {
                void SigoUpdater.openReleaseNotes();
              }}
            >
              <Text>Release notes</Text>
            </View>
            <View
              testID="desktop-updater-settings-restart"
              role="button"
              class="rounded-full px-3 py-1"
              onPress={() => {
                void SigoUpdater.installAndRestart();
              }}
            >
              <Text>Restart to update</Text>
            </View>
          </View>
        </View>
      ) : snap.state === "downloading" ? (
        <View class="flex-col gap-1">
          <Text testID="desktop-updater-progress">
            {`Downloading update (${snap.progressPercent}%)...`}
          </Text>
        </View>
      ) : snap.state === "available" ? (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text class="font-semibold">{`Version ${snap.availableVersion} is available`}</Text>
            <Text>{`Version ${snap.currentVersion}`}</Text>
          </View>
          <View class="flex-row items-center gap-2">
            <View
              testID="desktop-updater-settings-notes"
              role="button"
              class="rounded-full px-3 py-1"
              onPress={() => {
                void SigoUpdater.openReleaseNotes();
              }}
            >
              <Text>Release notes</Text>
            </View>
            <View
              testID="desktop-updater-settings-download"
              role="button"
              class="rounded-full px-3 py-1"
              onPress={() => {
                void SigoUpdater.downloadUpdate();
              }}
            >
              <Text>Download update</Text>
            </View>
          </View>
        </View>
      ) : (
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-col gap-1">
            <Text>{`Version ${snap.currentVersion}`}</Text>
            <Text>
              {snap.state === "checking" ? "Checking for updates..." : "Sigo is up to date."}
            </Text>
          </View>
          <View
            testID="desktop-updater-settings-check"
            role="button"
            class="rounded-full px-3 py-1"
            onPress={() => {
              void SigoUpdater.checkForUpdates(true);
            }}
          >
            <Text>Check for updates</Text>
          </View>
        </View>
      )}

      {snap.errorMessage ? (
        <View testID="desktop-updater-error" role="alert">
          <Text>{snap.errorMessage}</Text>
        </View>
      ) : null}

      <View class="flex-row items-center justify-between gap-3">
        <View class="flex-col gap-1">
          <Text>Download updates automatically</Text>
          <Text>Verified updates download in the background</Text>
        </View>
        <View
          testID="desktop-updater-auto-toggle"
          role="switch"
          class="rounded-full px-3 py-1"
          onPress={() => {
            void SigoUpdater.setAutoCheckPreference(!snap.autoCheck);
          }}
        >
          <Text>{snap.autoCheck ? "On" : "Off"}</Text>
        </View>
      </View>
    </View>
  );
}
