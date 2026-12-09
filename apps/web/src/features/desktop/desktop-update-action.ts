import type { DesktopUpdateSnapshot } from "./desktop-workbench.ts";

export type PrimaryDesktopUpdateAction =
  | { readonly kind: "install"; readonly label: "Restart to update" }
  | { readonly kind: "installing"; readonly label: "Restarting..." }
  | { readonly kind: "downloading"; readonly label: "Downloading..." }
  | { readonly kind: "download"; readonly label: "Download update" }
  | { readonly kind: "open_download_page"; readonly label: "Download update" };

/** Resolves the primary update CTA state shared by Settings, update toasts, and required banners. */
export function resolvePrimaryDesktopUpdateAction(
  snapshot: Pick<DesktopUpdateSnapshot, "status" | "canAutoUpdate" | "downloadUrl">,
): PrimaryDesktopUpdateAction | undefined {
  if (snapshot.status === "downloaded") {
    return { kind: "install", label: "Restart to update" };
  }
  if (snapshot.status === "installing") {
    return { kind: "installing", label: "Restarting..." };
  }
  if (snapshot.status === "downloading") {
    return { kind: "downloading", label: "Downloading..." };
  }
  if (snapshot.canAutoUpdate) {
    return { kind: "download", label: "Download update" };
  }
  if (snapshot.downloadUrl) {
    return { kind: "open_download_page", label: "Download update" };
  }
  return undefined;
}
