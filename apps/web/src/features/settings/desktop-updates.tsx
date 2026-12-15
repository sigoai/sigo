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

// Desktop-only "Updates" section inside Settings -> General (ADR-0051, DeskSettingsGeneral, decision 0143).
// One status row says where this copy stands and holds its action; once a newer version is known that row
// becomes the update, with its primary action (Download update, Restart to update). Then the auto-download switch.

function statusDescription(snapshot: DesktopUpdateSnapshot): string {
  switch (snapshot.status) {
    case "disabled":
      return "Automatic updates are disabled in this build.";
    case "checking":
      return "Checking for updates...";
    case "up_to_date":
      return "Sigo is up to date.";
    case "error":
      return "Update check failed.";
    default:
      return "Check for the latest Sigo desktop release.";
  }
}

/** Title of the status row once a newer version is known. */
function updateTitle(snapshot: DesktopUpdateSnapshot, target: string): string {
  if (snapshot.status === "downloaded" || snapshot.status === "installing")
    return `Version ${target} is ready`;
  return snapshot.required ? `Version ${target} is required` : `Version ${target} is available`;
}

function updateDescription(snapshot: DesktopUpdateSnapshot): string {
  if (snapshot.status === "installing") return "Restarting to update...";
  const current = `You have ${snapshot.currentVersion}.`;
  if (snapshot.status === "downloaded") return `${current} Running terminals stay untouched.`;
  if (snapshot.canAutoUpdate) return `${current} Download it in Sigo when you are ready.`;
  return `${current} Download the installer from GitHub Releases.`;
}

export function DesktopUpdatesSection() {
  const updates = useDesktopUpdates();
  const setAutoDownload = useSetDesktopAutoDownload();
  const snapshot = updates.data;
  const installing = snapshot?.status === "installing";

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
          <UpdateStatusRow snapshot={snapshot} />
          <SettingsRow
            label="Download updates automatically"
            description="Verified updates download in the background"
          >
            <Switch
              size="md"
              aria-label="Download updates automatically"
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

function UpdateStatusRow({ snapshot }: { snapshot: DesktopUpdateSnapshot }) {
  const check = useCheckForDesktopUpdates();
  const download = useDownloadDesktopUpdate();
  const install = useInstallDesktopUpdate();
  const openReleaseNotes = useOpenDesktopReleaseNotes();
  const openDownloadPage = useOpenDesktopDownloadPage();
  const target = snapshot.targetVersion;
  const action = resolvePrimaryDesktopUpdateAction(snapshot);

  if (snapshot.status === "downloading") {
    const percent = Math.round(snapshot.progress?.percent ?? 0);
    return (
      <SettingsRow
        layout="stacked"
        label={`Downloading update (${percent}%)...`}
        description={
          target
            ? `Downloading version ${target} in the background.`
            : "Downloading verified update in the background."
        }
      >
        <Progress
          value={percent}
          aria-label="Update download progress"
          className="bg-fill-strong"
        />
      </SettingsRow>
    );
  }

  const known =
    target !== undefined &&
    (snapshot.status === "available_manual" ||
      snapshot.status === "downloaded" ||
      snapshot.status === "installing");
  if (!known) {
    const checking = snapshot.status === "checking" || check.isPending;
    return (
      <SettingsRow
        label={`Version ${snapshot.currentVersion}`}
        description={statusDescription(snapshot)}
      >
        <Button
          type="button"
          variant="secondary"
          size="small"
          loading={checking}
          disabled={snapshot.status === "disabled" || snapshot.status === "installing" || checking}
          onClick={() => check.mutate()}
        >
          {checking ? "Checking..." : "Check for updates"}
        </Button>
      </SettingsRow>
    );
  }

  return (
    <SettingsRow
      label={<span className="font-semibold">{updateTitle(snapshot, target)}</span>}
      description={updateDescription(snapshot)}
    >
      {snapshot.releaseNotesUrl && (
        <Button
          type="button"
          variant="ghost"
          size="small"
          className="text-fg-muted"
          disabled={openReleaseNotes.isPending}
          onClick={() => openReleaseNotes.mutate()}
        >
          Release notes
        </Button>
      )}
      {(action?.kind === "install" || action?.kind === "installing") && (
        <Button
          type="button"
          variant="accent"
          size="small"
          loading={action.kind === "installing" || install.isPending}
          onClick={() => install.mutate()}
        >
          Restart to update
        </Button>
      )}
      {action?.kind === "download" && (
        <Button
          type="button"
          variant="accent"
          size="small"
          loading={download.isPending}
          onClick={() => download.mutate()}
        >
          {action.label}
        </Button>
      )}
      {action?.kind === "open_download_page" && (
        <Button
          type="button"
          variant="accent"
          size="small"
          disabled={openDownloadPage.isPending}
          onClick={() => openDownloadPage.mutate()}
        >
          {action.label}
        </Button>
      )}
    </SettingsRow>
  );
}
