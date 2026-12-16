import { isPersonalAccessTokenBearer } from "@sigo/accounts/contract";
import { readAccountProfiles } from "@sigo/accounts/server";
import {
  explainerShareInputSchema,
  EXPLAINERS_PATH,
  EXPLAINER_SHARE_AUDIENCES_PATH,
  type ExplainerSearchHit,
  type ExplainerHistoryDays,
} from "@sigo/explainers/contract";
import { findWorkspace, listMemberWorkspaceRosters, listWorkspaces } from "@sigo/workspaces/server";
import { z } from "zod";

import { readBearerToken } from "./account-sync-auth.ts";
import { readBoundedText } from "./cloud-api-support.ts";
import type { Database } from "./database.ts";
import { handleExplainerComments } from "./explainer-comments-api.ts";
import { handleExplainerMentions } from "./explainer-mention-api.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import {
  EXPLAINER_PROJECT_QUERY,
  EXPLAINER_PROJECTS_QUERY,
  WORKSPACE_EXPLAINERS_QUERY,
  workspaceExplainerEntrySchema,
  type WorkspaceExplainerEntry,
} from "./workspace-explainer-sharing.ts";
import type { WorkspaceStore } from "./workspace-store.ts";

interface SharingDeps {
  db: Database;
  stores: DurableObjectNamespace<ExplainerStore>;
  workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  accountId: string;
  historyDays: (accountId: string) => Promise<ExplainerHistoryDays>;
}

type Route =
  | { kind: "owner"; id: string }
  | {
      kind: "member";
      workspaceId: string | undefined;
      entryId: string | undefined;
      comments: boolean;
    };

const code = (status: number, value: string) => Response.json({ code: value }, { status });
const gone = () => code(404, "NOT_SHARED");

function matchRoute(pathname: string): Route | undefined {
  const path = pathname.slice(EXPLAINERS_PATH.length + 1).split("/");
  const [first, second, third, fourth] = path;
  const comments = path.length === 4 && fourth === "comments";
  if (first === "shared" && (path.length <= 3 || comments)) {
    const workspaceId = second && z.string().min(1).max(256).safeParse(decodeURIComponent(second));
    const entryId = third && z.uuid().safeParse(third);
    if ((path.length >= 2 && !workspaceId) || (path.length >= 3 && !entryId)) return;
    if ((workspaceId && !workspaceId.success) || (entryId && !entryId.success)) return;
    return {
      kind: "member",
      comments,
      workspaceId: workspaceId ? workspaceId.data : undefined,
      entryId: entryId ? entryId.data : undefined,
    };
  }
  if (second === "share" && path.length === 2 && z.uuid().safeParse(first).success && first)
    return { kind: "owner", id: first };
}

async function workspaceEntries(
  deps: SharingDeps,
  workspaceId: string,
  rosterVersion: number,
  entryId: string | null,
): Promise<WorkspaceExplainerEntry[]> {
  const json = await deps.workspaceStore.getByName(workspaceId).queryJson({
    workspaceId,
    accountId: deps.accountId,
    expectedRosterVersion: rosterVersion,
    type: WORKSPACE_EXPLAINERS_QUERY,
    payloadJson: JSON.stringify(entryId),
  });
  return (
    z
      .array(workspaceExplainerEntrySchema)
      .nullable()
      .parse(JSON.parse(json) as unknown) ?? []
  );
}

async function workspaceRoster(deps: SharingDeps, workspaceId: string) {
  return (await listMemberWorkspaceRosters(deps.db, deps.accountId)).find(
    ({ id }) => id === workspaceId,
  );
}

function ownerStub(deps: SharingDeps, authorId: string) {
  return deps.stores.getByName(authorId);
}

async function authorName(deps: SharingDeps, workspaceId: string, authorId: string) {
  if (!(await findWorkspace(deps.db, authorId, workspaceId))) return undefined;
  const [profile] = await readAccountProfiles(deps.db, [authorId]);
  return profile?.name ?? "Workspace member";
}

async function shareOwner(request: Request, deps: SharingDeps, id: string) {
  const store = ownerStub(deps, deps.accountId);
  if (request.method === "GET") {
    const projects = new URL(request.url).searchParams.get("projects");
    if (projects === null) return Response.json(await store.share(id));
    const roster = await workspaceRoster(deps, projects);
    const workspace = roster && (await findWorkspace(deps.db, deps.accountId, projects));
    if (!workspace || workspace.role === "guest") return code(403, "FORBIDDEN");
    const json = await deps.workspaceStore.getByName(projects).queryJson({
      workspaceId: projects,
      accountId: deps.accountId,
      expectedRosterVersion: roster.rosterVersion,
      type: EXPLAINER_PROJECTS_QUERY,
      payloadJson: "null",
    });
    return new Response(json, { headers: { "Content-Type": "application/json" } });
  }
  if (request.method !== "POST") return code(405, "METHOD_NOT_ALLOWED");
  const text = await readBoundedText(request, 4096);
  if (text === undefined) return code(413, "REQUEST_TOO_LARGE");
  let input: unknown;
  try {
    input = JSON.parse(text) as unknown;
  } catch {
    return code(400, "INVALID_REQUEST");
  }
  const parsed = explainerShareInputSchema.safeParse(input);
  if (!parsed.success) return code(400, "INVALID_REQUEST");
  const { workspaceId, projectId, ifUnshared } = parsed.data;
  if (workspaceId) {
    const roster = await workspaceRoster(deps, workspaceId);
    const workspace = roster && (await findWorkspace(deps.db, deps.accountId, workspaceId));
    if (!workspace || workspace.role === "guest") return code(403, "FORBIDDEN");
    const stub = deps.workspaceStore.getByName(workspaceId);
    const role = await stub.getMemberState(workspaceId, deps.accountId, roster.rosterVersion);
    if (!role || role.role === "guest") return code(403, "FORBIDDEN");
    if (
      projectId &&
      (await stub.queryJson({
        workspaceId,
        accountId: deps.accountId,
        expectedRosterVersion: roster.rosterVersion,
        type: EXPLAINER_PROJECT_QUERY,
        payloadJson: JSON.stringify(projectId),
      })) !== "true"
    )
      return code(400, "PROJECT_NOT_FOUND");
  }
  const next = await store.updateShare(
    id,
    workspaceId ? { workspaceId, projectId } : null,
    ifUnshared ? null : undefined,
  );
  if (next === "conflict") return code(409, "ALREADY_SHARED");
  if (next === "not_found") return code(404, "NOT_FOUND");
  if (next === "pending") return code(503, "PROJECTION_PENDING");
  return Response.json(next);
}

export async function searchSharedExplainers(
  deps: SharingDeps,
  query: string,
): Promise<ExplainerSearchHit[]> {
  const rosters = (await listMemberWorkspaceRosters(deps.db, deps.accountId)).slice(0, 6);
  const groups = await Promise.all(
    rosters.map(async ({ id, rosterVersion }) => {
      const entries = (await workspaceEntries(deps, id, rosterVersion, null))
        .filter(({ authorId }) => authorId !== deps.accountId)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 50);
      const authors = new Map<string, WorkspaceExplainerEntry[]>();
      for (const entry of entries) {
        const candidates = authors.get(entry.authorId);
        if (candidates) candidates.push(entry);
        else if (authors.size < 4) authors.set(entry.authorId, [entry]);
      }
      const matches = await Promise.all(
        Array.from(authors, async ([authorId, candidates]) => {
          if (!(await findWorkspace(deps.db, authorId, id))) return [];
          const result = await ownerStub(deps, authorId).searchShared(
            query,
            id,
            candidates.map(({ id, entryId }) => ({ id, entryId })),
          );
          if (!result.ok || !(await findWorkspace(deps.db, authorId, id))) return [];
          return result.value.hits;
        }),
      );
      const current = await workspaceRoster(deps, id);
      return current?.rosterVersion === rosterVersion ? matches.flat() : [];
    }),
  );
  return groups
    .flat()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 30);
}

async function listShared(deps: SharingDeps, workspaceId?: string): Promise<Response> {
  const available = await listMemberWorkspaceRosters(deps.db, deps.accountId);
  const workspaces = workspaceId ? available.filter(({ id }) => id === workspaceId) : available;
  if (workspaceId && workspaces.length === 0) return gone();
  const lists = await Promise.all(
    workspaces.map(async ({ id, rosterVersion }) => {
      const entries = await workspaceEntries(deps, id, rosterVersion, null);
      const items = await Promise.all(
        entries.map(async (entry) => {
          if (!workspaceId && entry.authorId === deps.accountId) return;
          const name = await authorName(deps, id, entry.authorId);
          if (name === undefined) return;
          const summary = await ownerStub(deps, entry.authorId).sharedSummary(
            entry.id,
            id,
            entry.entryId,
          );
          if (summary)
            return {
              entryId: entry.entryId,
              workspaceId: id,
              projectId: entry.projectId,
              title: summary.title,
              version: summary.version,
              updatedAt: summary.updatedAt,
              thumbnail: summary.thumbnail,
              authorName: name || "Workspace member",
            };
        }),
      );
      return { id, items };
    }),
  );
  const current = new Set(
    (await listMemberWorkspaceRosters(deps.db, deps.accountId)).map(({ id }) => id),
  );
  if (workspaceId && !current.has(workspaceId)) return gone();
  const items = lists.flatMap(({ id, items }) =>
    current.has(id) ? items.filter((item) => item !== undefined) : [],
  );
  return Response.json({ items: items.sort((a, b) => b.updatedAt - a.updatedAt) });
}

async function sharedEntry(
  request: Request,
  deps: SharingDeps,
  workspaceId: string,
  entryId: string,
  comments: boolean,
): Promise<Response> {
  const roster = await workspaceRoster(deps, workspaceId);
  if (!roster) return gone();
  const [entry] = await workspaceEntries(deps, workspaceId, roster.rosterVersion, entryId);
  if (!entry) return gone();
  const store = ownerStub(deps, entry.authorId);
  if (comments)
    return handleExplainerComments(request, {
      entry,
      owner: store,
      workspace: deps.workspaceStore.getByName(workspaceId),
      access: {
        workspaceId,
        entryId,
        accountId: deps.accountId,
        rosterVersion: roster.rosterVersion,
      },
      isCurrentMember: async (accountId) =>
        Boolean(await findWorkspace(deps.db, accountId, workspaceId)),
      historyDays: deps.historyDays,
    });
  if (request.method === "POST") {
    const workspace = await findWorkspace(deps.db, deps.accountId, workspaceId);
    if (!workspace || workspace.role !== "owner") return code(403, "FORBIDDEN");
    const result = await store.updateShare(entry.id, null, { workspaceId, entryId });
    return result === "not_found" ? gone() : new Response(null, { status: 204 });
  }
  if (request.method !== "GET") return code(405, "METHOD_NOT_ALLOWED");
  const name = await authorName(deps, workspaceId, entry.authorId);
  if (name === undefined) return gone();
  const params = new URL(request.url).searchParams;
  const version = params.get("version");
  const known = params.get("known");
  const versionNumber = z.coerce.number().int().positive();
  const key = version === null ? undefined : versionNumber.safeParse(version);
  const knownVersion = known === null ? undefined : versionNumber.safeParse(known);
  if ((key && !key.success) || (knownVersion && (!knownVersion.success || key)))
    return code(400, "INVALID_VERSION");
  const thumbnail = params.get("thumbnail");
  if (thumbnail !== null) {
    if (!key?.success || (thumbnail !== "desktop" && thumbnail !== "phone"))
      return code(400, "INVALID_REQUEST");
    const result = await store.sharedThumbnail(
      entry.id,
      workspaceId,
      entryId,
      { version: key.data, width: thumbnail },
      await deps.historyDays(entry.authorId),
    );
    if (
      !result ||
      !(await findWorkspace(deps.db, deps.accountId, workspaceId)) ||
      !(await findWorkspace(deps.db, entry.authorId, workspaceId))
    )
      return gone();
    return Response.json(result);
  }
  const summary = knownVersion && (await store.sharedSummary(entry.id, workspaceId, entryId));
  if (summary && summary.version === knownVersion?.data) {
    if (
      !(await findWorkspace(deps.db, deps.accountId, workspaceId)) ||
      !(await findWorkspace(deps.db, entry.authorId, workspaceId))
    )
      return gone();
    return new Response(null, { status: 204 });
  }
  const value = await store.sharedVersion(
    entry.id,
    workspaceId,
    entryId,
    await deps.historyDays(entry.authorId),
    key?.data,
  );
  if (
    !value ||
    !(await findWorkspace(deps.db, deps.accountId, workspaceId)) ||
    !(await findWorkspace(deps.db, entry.authorId, workspaceId))
  )
    return gone();
  if (value === "unavailable") return code(503, "STORAGE_UNAVAILABLE");
  return Response.json({
    ...value,
    workspaceId,
    entryId,
    projectId: entry.projectId,
    authorName: name || "Workspace member",
  });
}

export async function handleExplainerSharing(
  request: Request,
  deps: SharingDeps,
): Promise<Response | undefined> {
  const mention = await handleExplainerMentions(request, deps, async (workspaceId, entry) => {
    const name = await authorName(deps, workspaceId, entry.authorId);
    if (name === undefined) return;
    const summary = await ownerStub(deps, entry.authorId).sharedSummary(
      entry.id,
      workspaceId,
      entry.entryId,
    );
    if (!summary || !(await findWorkspace(deps.db, entry.authorId, workspaceId))) return;
    return {
      ...summary,
      entryId: entry.entryId,
      workspaceId,
      projectId: entry.projectId,
      authorName: name,
    };
  });
  if (mention) return mention;
  if (new URL(request.url).pathname === EXPLAINER_SHARE_AUDIENCES_PATH) {
    if (request.method !== "GET") return code(405, "METHOD_NOT_ALLOWED");
    const [targets, workspaces] = await Promise.all([
      ownerStub(deps, deps.accountId).shareTargets(),
      listWorkspaces(deps.db, deps.accountId),
    ]);
    const names = new Map(workspaces.map(({ id, name }) => [id, name]));
    return Response.json(
      targets.flatMap(({ id, workspaceId }) => {
        const workspaceName = names.get(workspaceId);
        return workspaceName === undefined ? [] : [{ id, workspaceName }];
      }),
    );
  }
  let route: Route | undefined;
  try {
    route = matchRoute(new URL(request.url).pathname);
  } catch (error) {
    if (error instanceof URIError) return code(400, "INVALID_REQUEST");
    throw error;
  }
  if (!route) return;
  const bearer = readBearerToken(request);
  if (
    bearer &&
    isPersonalAccessTokenBearer(bearer) &&
    (request.method === "POST" || (route.kind === "member" && route.comments))
  )
    return code(403, "APPROVAL_REQUIRED");
  if (route.kind === "owner") return shareOwner(request, deps, route.id);
  if (route.workspaceId && route.entryId)
    return sharedEntry(request, deps, route.workspaceId, route.entryId, route.comments);
  if (request.method !== "GET") return code(405, "METHOD_NOT_ALLOWED");
  return listShared(deps, route.workspaceId);
}
