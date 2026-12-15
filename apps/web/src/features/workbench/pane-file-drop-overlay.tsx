export function PaneFileDropOverlay({
  mode,
  computerName,
  title,
  relativePath,
}: {
  mode: string | null;
  computerName: string;
  title: string;
  relativePath: string | undefined;
}) {
  return (
    <div
      role="region"
      aria-label="Release to send file"
      data-slot="pane-file-drop"
      className="pane-file-drop-overlay"
    >
      <svg
        width={28}
        height={28}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="pane-file-drop-icon"
      >
        <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v4h16v-4" />
      </svg>
      <span className="pane-file-drop-title">
        {mode === "observing"
          ? "Take control to insert"
          : mode === "upload"
            ? `Upload to ${computerName} and insert path`
            : `Insert path into ${title}`}
      </span>
      {mode !== "observing" && (
        <span className="pane-file-drop-detail">
          {relativePath
            ? `${relativePath} · will not press Enter automatically`
            : "Won't press Enter"}
        </span>
      )}
    </div>
  );
}
