import { readAccountProfiles } from "@sigo/accounts/server";
import { EXPLAINER_MENTIONS_PATH, type ExplainerMention } from "@sigo/explainers/contract";
import { findWorkspace } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  liveAuthor,
  readSharedExplainerSummary,
  reconcileDepartedExplainerEntry,
  workspaceRoster,
  type SharingDeps,
} from "./explainer-shared-access.ts";
import {
  WORKSPACE_EXPLAINERS_QUERY,
  WORKSPACE_EXPLAINER_MENTION_QUERY,
  workspaceExplainerEntrySchema,
} from "./workspace-explainer-sharing.ts";

const entryList = z.array(workspaceExplainerEntrySchema).nullable();
const pathPayload = z.tuple([z.string().min(1).max(256), z.uuid().optional()]);
const gone = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

async function readOwnMentions(
  deps: SharingDeps,
  workspaceId: string,
  workspace: { role: string; name: string },
  id: string | undefined,
): Promise<ExplainerMention[]> {
  const store = deps.stores.getByName(deps.accountId);
  const [list, targets, profiles] = await Promise.all([
    store.list(),
    store.shareTargets(),
    readAccountProfiles(deps.db, [deps.accountId]),
  ]);
  if (!list.ok) return [];
  const shares = new Map(targets.map((target) => [target.id, target.workspaceId]));
  return list.value.items
    .filter((item) => item.deletedAt == null && (!id || item.id === id))
    .map(({ id, title, version, thumbnail }) => {
      const share = shares.get(id);
      return {
        id,
        entryId: null,
        title,
        version,
        thumbnail: thumbnail ? 1 : undefined,
        authorName: profiles[0]?.name ?? "You",
        audience:
          share === undefined ? "Only you" : share === workspaceId ? workspace.name : "Shared",
        canShare: workspace.role !== "guest" && share === undefined,
      };
    });
}

async function readWorkspaceMentions(
  deps: SharingDeps,
  workspaceId: string,
  version: number,
  name: string,
  id: string | undefined,
): Promise<ExplainerMention[]> {
  const json = await deps.workspaceStore.getByName(workspaceId).queryJson({
    workspaceId,
    accountId: deps.accountId,
    expectedRosterVersion: version,
    type: id ? WORKSPACE_EXPLAINER_MENTION_QUERY : WORKSPACE_EXPLAINERS_QUERY,
    payloadJson: JSON.stringify(id ?? null),
  });
  const entries = entryList.parse(JSON.parse(json) as unknown) ?? [];
  const mentions: ExplainerMention[] = [];
  // Resolve exact Workspace links before a private-first reference to the original.
  const candidates = id
    ? entries
    : entries.filter(
        (entry) => entry.copyState === "retained" || entry.authorId !== deps.accountId,
      );
  for (const entry of candidates) {
    let summary = await readSharedExplainerSummary(deps, workspaceId, entry);
    if (
      !summary &&
      id &&
      entry.copyState !== "retained" &&
      (entry.copyState === "pending" || !(await liveAuthor(deps, workspaceId, entry)))
    ) {
      const copy = await reconcileDepartedExplainerEntry(deps, workspaceId, version, entry);
      if (copy && copy !== "pending")
        summary = await readSharedExplainerSummary(deps, workspaceId, copy);
    }
    if (summary) {
      const { entryId, title, version, thumbnail, authorName, formerMember } = summary;
      mentions.push({
        id: entryId,
        entryId,
        title,
        version,
        thumbnail: thumbnail ? 1 : undefined,
        ...(formerMember && { formerMember }),
        authorName,
        audience: name,
        canShare: false,
      });
      if (id) break;
    }
  }
  return mentions;
}

export async function handleExplainerMentions(
  request: Request,
  deps: SharingDeps,
): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(`${EXPLAINER_MENTIONS_PATH}/`)) return;
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const segments = pathname.slice(EXPLAINER_MENTIONS_PATH.length + 1).split("/");
  if (segments.length > 2) return gone();
  const [workspacePath, id] = segments;
  let workspaceId: string;
  try {
    const parsed = pathPayload.safeParse([decodeURIComponent(workspacePath ?? ""), id]);
    if (!parsed.success) return gone();
    [workspaceId] = parsed.data;
  } catch (error) {
    if (error instanceof URIError) return gone();
    throw error;
  }

  const version = (await workspaceRoster(deps, workspaceId))?.rosterVersion;
  if (version === undefined) return gone();
  const workspace = await findWorkspace(deps.db, deps.accountId, workspaceId);
  if (!workspace) return gone();

  const mine = await readOwnMentions(deps, workspaceId, workspace, id);
  const shared =
    id && mine.length
      ? []
      : await readWorkspaceMentions(deps, workspaceId, version, workspace.name, id);
  if ((await workspaceRoster(deps, workspaceId))?.rosterVersion !== version) return gone();
  const items = [...mine, ...shared];
  if (id && items.length === 0) return gone();
  return Response.json({ items }, { headers: { "Cache-Control": "no-store" } });
}
