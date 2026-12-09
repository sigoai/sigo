import {
  Alert,
  AlertDescription,
  Button,
  Progress,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
  Switch,
} from "../../ui/index.ts";
import { resolvePrimaryDesktopUpdateAction } from "../desktop/desktop-update-action.ts";
import type { DesktopUpdateSnapshot } from "../desktop/desktop-workbench.ts";
import {
  useCheckForDesktopUpdates,
  useDesktopUpdates,
  useDownloadDesktopUpdate,
  useInstallDesktopUpdate,
  useOpenDesktopDownloadPage,
  useOpenDesktopReleaseNotes,
  useSetDesktopAutoDownload,
} from "../desktop/use-desktop-updates.ts";

// Desktop-only "Updates" section inside Settings -> General (ADR-0051).
// No dedicated design board: reuses SettingsSection, SettingsGroup, SettingsRow, Progress, Switch, Button, and Alert.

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
    case "downloading":
      return snapshot.targetVersion
        ? `Preparing version ${snapshot.targetVersion}...`
        : "Preparing update...";
    case "downloaded":
      return snapshot.targetVersion
        ? `Version ${snapshot.targetVersion} is ready to install.`
        : "Update is ready to install.";
    case "installing":
      return "Restarting to update...";
    case "error":
      return "Update check failed.";
  }
}

function actionDescription(snapshot: DesktopUpdateSnapshot): string {
  if (snapshot.status === "downloaded") {
    return "Restart Sigo to switch to the new version. Running terminals stay untouched.";
  }
  if (snapshot.canAutoUpdate) {
    return snapshot.required
      ? "This update is required. Download and restart to continue."
      : "Download the update in Sigo when you are ready.";
  }
  return snapshot.required
    ? "This update is required. Download the latest installer to continue."
    : "Download the latest installer from GitHub Releases.";
}

export function DesktopUpdatesSection() {
  const updates = useDesktopUpdates();
  const check = useCheckForDesktopUpdates();
  const download = useDownloadDesktopUpdate();
  const install = useInstallDesktopUpdate();
  const setAutoDownload = useSetDesktopAutoDownload();
  const openReleaseNotes = useOpenDesktopReleaseNotes();
  const openDownloadPage = useOpenDesktopDownloadPage();

  const snapshot = updates.data;
  const primaryAction = snapshot ? resolvePrimaryDesktopUpdateAction(snapshot) : undefined;
  const checking = snapshot?.status === "checking" || check.isPending;
  const installing = snapshot?.status === "installing" || install.isPending;
  const downloadPercent = Math.round(snapshot?.progress?.percent ?? 0);
  const checkDisabled =
    !snapshot ||
    snapshot.status === "disabled" ||
    checking ||
    snapshot.status === "downloading" ||
    installing;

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
          {snapshot.status === "downloading" && (
            <SettingsRow
              layout="stacked"
              label={`Downloading update (${downloadPercent}%)...`}
              description={
                snapshot.targetVersion
                  ? `Downloading version ${snapshot.targetVersion} in the background.`
                  : "Downloading verified update in the background."
              }
            >
              <Progress
                value={downloadPercent}
                aria-label="Update download progress"
                className="bg-fill-strong"
              />
            </SettingsRow>
          )}
          {snapshot.targetVersion &&
            (snapshot.status === "available_manual" || snapshot.status === "downloaded") && (
              <SettingsRow
                label={
                  snapshot.status === "downloaded"
                    ? `Version ${snapshot.targetVersion} ready to install`
                    : `Version ${snapshot.targetVersion} available`
                }
                description={actionDescription(snapshot)}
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
                {primaryAction?.kind === "install" && (
                  <Button
                    type="button"
                    variant="primary"
                    size="small"
                    loading={installing}
                    onClick={() => install.mutate()}
                  >
                    {primaryAction.label}
                  </Button>
                )}
                {primaryAction?.kind === "download" && (
                  <Button
                    type="button"
                    variant="primary"
                    size="small"
                    loading={download.isPending}
                    onClick={() => download.mutate()}
                  >
                    {primaryAction.label}
                  </Button>
                )}
                {primaryAction?.kind === "open_download_page" && (
                  <Button
                    type="button"
                    variant="primary"
                    size="small"
                    disabled={openDownloadPage.isPending}
                    onClick={() => openDownloadPage.mutate()}
                  >
                    {primaryAction.label}
                  </Button>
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
              disabled={snapshot.status === "disabled" || installing || setAutoDownload.isPending}
              onCheckedChange={(checked) => setAutoDownload.mutate(checked)}
            />
          </SettingsRow>
        </SettingsGroup>
      )}
      {snapshot?.errorMessage && (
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
