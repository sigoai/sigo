import {
  Alert,
  AlertDescription,
  Button,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
  Switch,
} from "../../ui/index.ts";
import type { DesktopUpdateSnapshot } from "../desktop/desktop-workbench.ts";
import {
  useCheckForDesktopUpdates,
  useDesktopUpdates,
  useInstallDesktopUpdate,
  useOpenDesktopDownloadPage,
  useOpenDesktopReleaseNotes,
  useSetDesktopAutoDownload,
} from "../desktop/use-desktop-updates.ts";

// Desktop-only "Updates" section inside Settings -> General (ADR-0049).
// No dedicated design board: reuses SettingsSection, SettingsGroup, SettingsRow, Switch, Button, and Alert.

function statusDescription(snapshot: DesktopUpdateSnapshot): string {
  switch (snapshot.status) {
    case "disabled":
      return "Automatic updates are disabled in this build.";
    case "idle":
      return "Check for the latest Sigo desktop release.";
    case "checking":
      return "Checking for updates...";
    case "up_to_date":
      return "Sigo is up to date.";
    case "available_manual":
      if (snapshot.targetVersion) {
        return snapshot.required
          ? `Version ${snapshot.targetVersion} is required for full compatibility.`
          : `Version ${snapshot.targetVersion} is available.`;
      }
      return "A newer version is available.";
    case "downloading": {
      const percent = Math.round(snapshot.progress?.percent ?? 0);
      return snapshot.targetVersion
        ? `Downloading version ${snapshot.targetVersion} (${percent}%)...`
        : `Downloading update (${percent}%)...`;
    }
    case "downloaded":
      return snapshot.targetVersion
        ? `Version ${snapshot.targetVersion} is ready to install.`
        : "Update is ready to install.";
    case "installing":
      return "Restarting Sigo to apply update...";
    case "error":
      return "Update check failed.";
  }
}

export function DesktopUpdatesSection() {
  const updates = useDesktopUpdates();
  const check = useCheckForDesktopUpdates();
  const install = useInstallDesktopUpdate();
  const setAutoDownload = useSetDesktopAutoDownload();
  const openReleaseNotes = useOpenDesktopReleaseNotes();
  const openDownloadPage = useOpenDesktopDownloadPage();

  const snapshot = updates.data;
  const checking = snapshot?.status === "checking" || check.isPending;
  const checkDisabled =
    !snapshot ||
    snapshot.status === "disabled" ||
    checking ||
    snapshot.status === "downloading" ||
    snapshot.status === "installing";

  return (
    <SettingsSection title="Updates">
      {updates.isPending && <Skeleton className="h-15.5 w-full" />}
      {updates.isError && (
        <Alert variant="destructive">
          <AlertDescription>Could not read update status.</AlertDescription>
        </Alert>
      )}
      {snapshot && (
        <SettingsGroup>
          <SettingsRow
            label={`Version ${snapshot.currentVersion}`}
            description={statusDescription(snapshot)}
          >
            <Button
              type="button"
              variant="outline"
              size="small"
              loading={checking}
              disabled={checkDisabled}
              onClick={() => check.mutate()}
            >
              {checking ? "Checking..." : "Check for updates"}
            </Button>
          </SettingsRow>
          {snapshot.targetVersion &&
            (snapshot.status === "available_manual" || snapshot.status === "downloaded") && (
              <SettingsRow
                label={
                  snapshot.status === "downloaded"
                    ? `Version ${snapshot.targetVersion} ready to install`
                    : `Version ${snapshot.targetVersion} available`
                }
                description={
                  snapshot.status === "downloaded"
                    ? "Restart Sigo to switch to the new version. Running terminals stay untouched."
                    : snapshot.required
                      ? "This update is required. Download the latest installer to continue."
                      : "Download the latest installer from GitHub Releases."
                }
              >
                {snapshot.releaseNotesUrl && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    disabled={openReleaseNotes.isPending}
                    onClick={() => openReleaseNotes.mutate()}
                  >
                    Release notes
                  </Button>
                )}
                {snapshot.status === "downloaded" ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="small"
                    loading={install.isPending}
                    onClick={() => install.mutate()}
                  >
                    Restart to update
                  </Button>
                ) : (
                  snapshot.downloadUrl && (
                    <Button
                      type="button"
                      variant="primary"
                      size="small"
                      disabled={openDownloadPage.isPending}
                      onClick={() => openDownloadPage.mutate()}
                    >
                      Download update
                    </Button>
                  )
                )}
              </SettingsRow>
            )}
          <SettingsRow
            label="Automatically download updates"
            description="Download verified updates in the background when available. Turn off to check and download manually."
          >
            <Switch
              size="md"
              aria-label="Automatically download updates"
              checked={snapshot.autoDownload}
              disabled={snapshot.status === "disabled" || setAutoDownload.isPending}
              onCheckedChange={(checked) => setAutoDownload.mutate(checked)}
            />
          </SettingsRow>
        </SettingsGroup>
      )}
      {snapshot?.status === "error" && snapshot.errorMessage && (
        <Alert variant="destructive">
          <AlertDescription>{snapshot.errorMessage}</AlertDescription>
        </Alert>
      )}
      {setAutoDownload.isError && (
        <Alert variant="destructive">
          <AlertDescription>Failed to update setting. Please try again.</AlertDescription>
        </Alert>
      )}
    </SettingsSection>
  );
}
