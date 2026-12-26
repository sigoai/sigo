import { type Accessor, Text, View } from "nsh";
import { SigoUpdater, type UpdaterSnapshot } from "sigo-native";

import { SettingsButton, SettingsRow } from "../ui/index.ts";

export interface UpdatePromptsProps {
  readonly snapshot: Accessor<UpdaterSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

/**
 * Native NSH update prompts aligned with DeskUpdateComplete, DeskSettingsGeneral (view=updateReady),
 * and DeskComputerOffline (state=updateDesktop) design boards.
 */
export function UpdatePrompts(props: UpdatePromptsProps) {
  return (
    <View testID="desktop-updater-slot">
      {() => {
        const snap = props.snapshot();
        const showToast = !snap.notices.bannerRequired && snap.notices.toastVisible;
        const showComplete = snap.state === "updateComplete";
        if (
          !snap.notices.bannerRequired &&
          !snap.restart.restarting &&
          !showComplete &&
          !showToast
        ) {
          return null;
        }
        return (
          <View testID="desktop-updater-root" class="flex-col gap-3 p-3">
            {snap.notices.bannerRequired ? <MinimumVersionBanner snap={snap} /> : null}
            {snap.restart.restarting ? (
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

/** Where this copy of Sigo stands, and its one action (`DeskSettingsGeneral.dc.html`). */
export function UpdateStatusRow(props: UpdateSectionProps) {
  const snap = props.snap;
  if (
    snap.state === "readyToRestart" ||
    snap.state === "available" ||
    snap.notices.bannerRequired
  ) {
    const ready = snap.state === "readyToRestart";
    return (
      <SettingsRow
        title={
          ready
            ? `Sigo ${snap.availableVersion} is ready`
            : snap.notices.bannerRequired
              ? `Sigo ${snap.minimumVersion} or later is required`
              : `Sigo ${snap.availableVersion} is available`
        }
        description={ready ? "Your terminals keep running" : `You have ${snap.currentVersion}`}
      >
        <SettingsButton
          testID="desktop-updater-settings-notes"
          label="Release notes"
          onPress={() => void SigoUpdater.openReleaseNotes()}
        />
        <SettingsButton
          testID={ready ? "desktop-updater-settings-restart" : "desktop-updater-settings-download"}
          variant="primary"
          label={ready ? "Restart" : "Download"}
          onPress={() => {
            if (ready) void SigoUpdater.installAndRestart();
            else if (snap.notices.bannerRequired) void SigoUpdater.openDownloadUrl();
            else void SigoUpdater.downloadUpdate();
          }}
        />
      </SettingsRow>
    );
  }
  if (snap.state === "downloading") {
    return (
      <SettingsRow
        title={`Sigo ${snap.currentVersion}`}
        value={`Downloading ${snap.availableVersion}, ${snap.progressPercent}%`}
      />
    );
  }
  const checking = snap.state === "checking";
  return (
    <SettingsRow
      title={`Sigo ${snap.currentVersion}`}
      description={
        snap.errorMessage ? `Couldn't check for updates. ${snap.errorMessage}` : undefined
      }
      tone="danger"
      descriptionTestID="desktop-updater-error"
    >
      <SettingsButton
        testID="desktop-updater-settings-check"
        label={checking ? "Checking…" : "Check for updates"}
        disabled={checking || snap.disabled}
        onPress={() => void SigoUpdater.checkForUpdates(true)}
      />
    </SettingsRow>
  );
}
