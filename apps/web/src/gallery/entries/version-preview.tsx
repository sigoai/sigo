import type { CollabRevisionDetail } from "@sigo/collab/schema";

import { VersionPreview } from "../../features/workspaces/versions/version-preview.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

function paragraph(blockId: string, text: string) {
  return { type: "paragraph", attrs: { blockId }, content: [{ type: "text", text }] };
}

const previous: CollabRevisionDetail = {
  id: "1",
  roomId: "task",
  entityId: "task",
  entityType: "task",
  revisionNumber: 1,
  byteLength: 100,
  schemaVersion: 1,
  createdAt: 1,
  editors: [],
  cause: "edit",
  restoredFromId: null,
  restoredFromCreatedAt: null,
  name: null,
  changes: null,
  title: null,
  body: {
    type: "doc",
    content: [
      paragraph(
        "a",
        "The pay button does not respond to clicks in some browsers. Customers on Safari cannot pay.",
      ),
      paragraph("b", "Refreshing the page helps once."),
    ],
  },
};
const revision: CollabRevisionDetail = {
  ...previous,
  id: "2",
  revisionNumber: 2,
  body: {
    type: "doc",
    content: [
      paragraph(
        "a",
        "The pay button on the checkout page does not respond to clicks in Safari. Customers on Safari cannot pay.",
      ),
      {
        type: "taskList",
        attrs: { blockId: "c" },
        content: [
          "The pay window opens within 300 ms in Safari 17",
          "Chrome and Firefox behave as before",
        ].map((text, i) => ({ type: "taskItem", content: [paragraph(String(i), text)] })),
      },
    ],
  },
};

function PreviewGallery() {
  return (
    <GalleryState title="Changes since the previous version" code="state=history">
      <div className="w-full max-w-170 bg-surface-pane p-4">
        <VersionPreview
          revision={revision}
          previous={previous}
          serviceOrigin=""
          getToken={async () => ""}
          failed={false}
          retry={() => {}}
          back={() => {}}
        />
      </div>
    </GalleryState>
  );
}

export const versionPreviewEntries = {
  "version-preview": { covers: [], render: PreviewGallery },
} satisfies GalleryGroup;
