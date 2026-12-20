import { type Accessor, Text, View } from "nsh";
import { SigoUpdater, type UpdaterSnapshot } from "sigo-native";

import { Button } from "../ui/index.ts";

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
        const showToast = !snap.bannerRequired && snap.toastVisible;
        const showComplete = snap.state === "updateComplete";
        if (!snap.bannerRequired && !snap.restarting && !showComplete && !showToast) {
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
          </View>
        );
      }}
    </View>
  );
}

/** Update controls belong to the application Settings window. */
export function UpdatesSettingsControls(props: Pick<UpdatePromptsProps, "snapshot">) {
  return <View>{() => <GeneralUpdatesSection snap={props.snapshot()} />}</View>;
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
      class="flex-col rounded-(--radius-card) bg-surface-group px-3"
    >
      {snap.state === "readyToRestart" ? (
        <View class="flex-row items-center justify-between gap-3 py-2">
          <View class="flex-col gap-1">
            <Text class="font-semibold text-fg">{`Version ${snap.availableVersion} is ready`}</Text>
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
        <View class="flex-col gap-1 py-2">
          <Text testID="desktop-updater-progress" class="text-fg-muted">
            {`Downloading update (${snap.progressPercent}%)...`}
          </Text>
        </View>
      ) : snap.state === "available" || snap.bannerRequired ? (
        <View class="flex-row items-center justify-between gap-3 py-2">
          <View class="flex-col gap-1">
            <Text class="font-semibold text-fg">
              {snap.bannerRequired
                ? `Update to Sigo v${snap.minimumVersion} required`
                : `Version ${snap.availableVersion} is available`}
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
                if (snap.bannerRequired) void SigoUpdater.openDownloadUrl();
                else void SigoUpdater.downloadUpdate();
              }}
            >
              <Text class="text-fg">Download update</Text>
            </View>
          </View>
        </View>
      ) : (
        <View class="flex-row items-center justify-between gap-3 py-2">
          <View class="flex-col gap-1">
            <Text class="text-fg">{`Version ${snap.currentVersion}`}</Text>
            <Text class="text-fg-muted">
              {snap.state === "checking"
                ? "Checking for updates..."
                : snap.errorMessage
                  ? "Update status unavailable."
                  : "Sigo is up to date."}
            </Text>
          </View>
          <Button
            testID="desktop-updater-settings-check"
            label="Check for updates"
            size="sm"
            disabled={snap.state === "checking" || snap.disabled}
            onPress={() => {
              void SigoUpdater.checkForUpdates(true);
            }}
          />
        </View>
      )}

      {snap.errorMessage ? (
        <View testID="desktop-updater-error" role="alert">
          <Text class="text-danger">{snap.errorMessage}</Text>
        </View>
      ) : null}

      <View class="flex-row items-center justify-between gap-3 border-t border-line-hair py-2">
        <View class="flex-col gap-1">
          <Text class="text-fg">Download updates automatically</Text>
          <Text class="text-fg-muted">Verified updates download in the background</Text>
        </View>
        <View
          testID="desktop-updater-auto-toggle"
          role="switch"
          focusable
          accessibilityLabel="Download updates automatically"
          accessibilityState={{ checked: snap.autoCheck }}
          class={`w-[36px] h-[20px] rounded-(--radius-capsule) p-0.5 flex-row items-center cursor-default ${snap.autoCheck ? "bg-fill-switch-on justify-end" : "bg-fill-switch-off justify-start"}`}
          onPress={() => {
            void SigoUpdater.setAutoCheckPreference(!snap.autoCheck);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              void SigoUpdater.setAutoCheckPreference(!snap.autoCheck);
            }
          }}
        >
          <View class="w-4 h-4 rounded-(--radius-capsule) bg-fill-switch-thumb" />
        </View>
      </View>
    </View>
  );
}
