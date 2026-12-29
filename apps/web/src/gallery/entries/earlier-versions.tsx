import type { CollabRevisionSummary } from "@sigo/collab/schema";
import { useState } from "react";

import { EarlierVersions } from "../../features/workspaces/versions/earlier-versions.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const now = Date.UTC(2026, 11, 24, 12);
const members = ["Mei", "Leen", "Ana", "Ken", "zio-314"].map((name) => ({
  accountId: name,
  name,
  role: "member" as const,
  joinedAt: 1,
  via: "invitation" as const,
  you: false,
}));
const base: CollabRevisionSummary = {
  id: "1",
  roomId: "demo",
  entityId: "demo",
  entityType: "document",
  revisionNumber: 1,
  byteLength: 100,
  schemaVersion: 1,
  createdAt: now - 7200000,
  editors: [],
  cause: "edit",
  restoredFromId: null,
  restoredFromCreatedAt: null,
  name: null,
  changes: null,
};
const changes = { added: 0, modified: 0, deleted: 0, titleChanged: false, moved: false };
const versions: CollabRevisionSummary[] = [
  { ...base, changes: { ...changes, added: 1, modified: 1, deleted: 2 } },
  {
    ...base,
    cause: "restore",
    restoredFromId: "older",
    restoredFromCreatedAt: Date.UTC(2026, 11, 19, 16, 20),
    createdAt: now - 86400000,
  },
  { ...base, name: "Before the Safari 17 release", createdAt: now - 86400000 },
  { ...base, changes: { ...changes, added: 1, modified: 2 }, createdAt: Date.UTC(2026, 11, 19) },
  { ...base, changes: { ...changes, titleChanged: true }, createdAt: Date.UTC(2026, 11, 4) },
  { ...base, cause: "start", createdAt: Date.UTC(2026, 11, 2) },
];
const authors = [
  ["Mei", "Leen"],
  ["Leen"],
  ["Leen"],
  ["Mei", "Leen", "Ana", "Ken"],
  ["Noor"],
  ["zio-314"],
];
function VersionsGallery() {
  const [rows, setRows] = useState(versions);
  const [selected, select] = useState<string | null>("1");
  return (
    <GalleryState title="Earlier versions" code="state=chosen">
      <div className="bg-surface-pane p-10">
        <EarlierVersions
          versions={rows.map((v, i) =>
            Object.assign({}, v, {
              id: String(i + 1),
              revisionNumber: versions.length - i,
              editors: (authors[i] ?? []).map((name) => ({
                kind: "member" as const,
                name,
                accountId: name,
              })),
            }),
          )}
          members={members}
          selected={selected}
          current={{ authorId: "Mei", at: now - 300000 }}
          now={now}
          state="ready"
          narrow={false}
          onName={(id, name) => {
            setRows((previous) =>
              previous.map((row, index) =>
                index === Number(id ?? 1) - 1 ? { ...row, name: name || null } : row,
              ),
            );
            return Promise.resolve(null);
          }}
          onSelect={select}
          onClose={() => select(null)}
          onRetry={() => {}}
          loadMore={undefined}
        />
      </div>
    </GalleryState>
  );
}
export const earlierVersionsEntries = {
  "earlier-versions": { covers: [], render: VersionsGallery },
} satisfies GalleryGroup;
