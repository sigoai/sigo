import { WifiOff } from "lucide-react";

// Offline-unavailable fallback shown when navigating offline to a Document whose body has not been
// completely downloaded to this device (ADR-0069, SIGO-800).

export interface DocumentOfflineUnavailableProps {
  readonly isDesktop: boolean;
  readonly interrupted: boolean;
  readonly noOfflineDocuments?: boolean | undefined;
}

export function DocumentOfflineUnavailable({
  isDesktop,
  interrupted,
  noOfflineDocuments = false,
}: DocumentOfflineUnavailableProps) {
  const devicePhrase = isDesktop ? "on this computer" : "in this browser";
  const heading = noOfflineDocuments ? "No Documents available offline" : "Not available offline";
  const detail = noOfflineDocuments
    ? `Documents you open or mark Available offline are kept ${devicePhrase}.`
    : interrupted
      ? `This Document did not finish downloading ${devicePhrase} before you went offline.`
      : `This Document is not kept ${devicePhrase}. Reconnect to open it.`;

  return (
    <section
      aria-label={heading}
      data-slot="document-offline-unavailable"
      className="flex min-w-0 flex-1 flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 pb-24 text-center">
        <WifiOff aria-hidden="true" className="size-6 text-fg-subtle" strokeWidth={1.5} />
        <h2 className="m-0 text-title font-semibold text-fg">{heading}</h2>
        <p className="m-0 max-w-90 text-body text-fg-muted">{detail}</p>
      </div>
    </section>
  );
}

export function formatOfflineTreeNote(isOffline: boolean, isDesktop: boolean): string | null {
  if (!isOffline) return null;
  return isDesktop
    ? "Offline. Showing the Documents kept on this computer."
    : "Offline. Showing the Documents kept in this browser.";
}

export function DocumentNotFoundState({ workspaceName }: { readonly workspaceName: string }) {
  return (
    <section aria-label="Document not found" className="flex min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 pb-24 text-center">
        <h2 className="m-0 text-title font-semibold text-fg">Document not found</h2>
        <p className="m-0 max-w-90 text-body text-fg-muted">
          This Document does not exist in {workspaceName} or has been removed.
        </p>
      </div>
    </section>
  );
}
