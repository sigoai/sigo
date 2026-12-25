import {
  ACCOUNT_ENVIRONMENTS_PATH,
  channelKeyCertificateSchema,
  environmentLinkRequestSchema,
  environmentOriginReportSchema,
  environmentRenameSchema,
  readAccountEnvironmentPath,
  readAccountEnvironmentChannelKeyPath,
  readAccountEnvironmentNamePath,
  readAccountEnvironmentOriginPath,
  readEnvironmentLinkETag,
  readRemovalCondition,
  verifyChannelKeyCertificate,
  type AccountEnvironments,
  type EnvironmentLinkError,
  type EnvironmentName,
  type EnvironmentOrigin,
  type EnvironmentStatus,
  type ReportedEnvironmentOrigin,
} from "@sigo/relay/contract";
import {
  beginEnvironmentUnlink,
  findDuplicateOf,
  finishEnvironmentUnlink,
  findEnvironmentLinkState,
  linkComputer,
  listAccountEnvironments,
  renameEnvironment,
  reportEnvironmentOrigin,
  rotateEnvironmentChannelKey,
  shownName,
  verifyEnvironmentLinkProof,
  verifyEnvironmentRequest,
  type AccountEnvironment,
  type RelayDatabase,
  type RelayLinkControl,
} from "@sigo/relay/server";

import type { AccountService } from "./account-service.ts";
import { accountAcceptsRegistration, type AccountServiceConfig } from "./auth.ts";
import {
  ANY_ACCOUNT_CREDENTIAL,
  authenticateForPolicy,
  SESSION_OR_PAT_CREDENTIAL,
} from "./credential.ts";
import { parseJson, readJsonBody, WebCors } from "./http.ts";

export const ENVIRONMENTS_RATE_LIMIT = { bucket: "environments", max: 120, windowSeconds: 60 };

export function isAccountEnvironmentPath(pathname: string): boolean {
  return (
    pathname === ACCOUNT_ENVIRONMENTS_PATH ||
    readAccountEnvironmentPath(pathname) !== undefined ||
    readAccountEnvironmentChannelKeyPath(pathname) !== undefined ||
    readAccountEnvironmentOriginPath(pathname) !== undefined ||
    readAccountEnvironmentNamePath(pathname) !== undefined
  );
}

interface AccountEnvironmentOptions {
  relay: RelayLinkControl;
  /** Whether the Service itself runs this Environment for the Account, whatever its daemon reports. */
  isCloud: (environmentId: string, accountId: string) => Promise<boolean>;
  quota: number;
  /** Day by which a computer without an origin must be updated; undefined while there is none. */
  updateBy: string | undefined;
}

/** Only the Service assigns `cloud`; any other Environment is what it reported. */
async function resolveOrigin(
  isCloud: AccountEnvironmentOptions["isCloud"],
  environmentId: string,
  accountId: string,
  reported: ReportedEnvironmentOrigin,
): Promise<EnvironmentOrigin> {
  return (await isCloud(environmentId, accountId)) ? { kind: "cloud" } : reported;
}

const MAX_BODY = 2048;
const NO_STORE = { "Cache-Control": "no-store" };

function failure(error: EnvironmentLinkError, status: number, headers: Record<string, string>) {
  return Response.json(error, { status, headers: { ...headers, ...NO_STORE } });
}

async function rotateChannelKey(
  request: Request,
  db: RelayDatabase,
  environmentId: string,
): Promise<Response> {
  if (request.method !== "PUT") return new Response(null, { status: 405 });
  const payload = channelKeyCertificateSchema.safeParse(await readJsonBody(request, MAX_BODY));
  if (!payload.success) return failure({ error: "invalid_request" }, 400, {});
  const link = await findEnvironmentLinkState(db, environmentId);
  if (!link || link.unlinking) return new Response(null, { status: 404, headers: NO_STORE });
  const verified = await verifyChannelKeyCertificate(payload.data, {
    environmentId,
    identityPin: link.publicKey,
  });
  if (!verified) return failure({ error: "invalid_proof" }, 400, {});
  await rotateEnvironmentChannelKey(db, verified.certificate, link);
  return new Response(null, { status: 204, headers: NO_STORE });
}

type EnvironmentLinkState = NonNullable<Awaited<ReturnType<typeof findEnvironmentLinkState>>>;

/** The active link of an Environment that signed the request with its identity key, or why it is refused. */
async function readSignedLink(
  request: Request,
  db: RelayDatabase,
  environmentId: string,
  body: string,
): Promise<EnvironmentLinkState | Response> {
  const link = await findEnvironmentLinkState(db, environmentId);
  if (!link || link.unlinking) return new Response(null, { status: 404, headers: NO_STORE });
  const signed = await verifyEnvironmentRequest({
    publicKey: link.publicKey,
    method: request.method,
    path: new URL(request.url).pathname,
    authorization: request.headers.get("Authorization"),
    body,
  });
  return signed ? link : failure({ error: "invalid_proof" }, 401, {});
}

/** An Environment linked before origins holds no Account credential, so it signs its report with its identity key. */
async function recordOrigin(
  request: Request,
  db: RelayDatabase,
  environmentId: string,
  { relay, isCloud }: AccountEnvironmentOptions,
): Promise<Response> {
  if (request.method !== "PUT") return new Response(null, { status: 405 });
  const body = await request.text();
  if (body.length > MAX_BODY) return failure({ error: "invalid_request" }, 400, {});
  const link = await readSignedLink(request, db, environmentId, body);
  if (link instanceof Response) return link;
  const report = environmentOriginReportSchema.safeParse(parseJson(body));
  if (!report.success) return failure({ error: "invalid_request" }, 400, {});
  if (report.data.accountId !== link.accountId)
    return new Response(null, { status: 404, headers: NO_STORE });
  const origin = await resolveOrigin(isCloud, environmentId, link.accountId, report.data.origin);
  try {
    const recorded = await reportEnvironmentOrigin(db, relay, { ...link, environmentId }, origin);
    return new Response(null, { status: recorded ? 204 : 404, headers: NO_STORE });
  } catch {
    // An interrupted replacement continues with the next report.
    return failure({ error: "link_pending" }, 503, {});
  }
}

/** Tells a computer the name that every client shows for it: the user may have changed it, or it may have a number. */
async function readOwnName(
  request: Request,
  db: RelayDatabase,
  environmentId: string,
): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const link = await readSignedLink(request, db, environmentId, "");
  if (link instanceof Response) return link;
  const body: EnvironmentName = { name: shownName({ environmentId, name: link.name }) };
  return Response.json(body, { headers: NO_STORE });
}

/** A request that an Account credential allows. */
interface AccountRequest {
  request: Request;
  db: RelayDatabase;
  accountId: string;
  headers: Record<string, string>;
  options: AccountEnvironmentOptions;
}

export async function handleAccountEnvironments(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: RelayDatabase,
  options: AccountEnvironmentOptions,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const id = readAccountEnvironmentPath(pathname);
  const rotationFor = readAccountEnvironmentChannelKeyPath(pathname);
  const originFor = readAccountEnvironmentOriginPath(pathname);
  const nameFor = readAccountEnvironmentNamePath(pathname);
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS" && !rotationFor && !originFor && !nameFor)
    return cors.preflight(request, {
      methods: id ? "DELETE, PATCH" : "GET",
      headers: id ? "Authorization, Content-Type, If-Match" : "Authorization",
    });
  if (!(await accounts.consumeRateLimit(request, ENVIRONMENTS_RATE_LIMIT))) {
    return Response.json(
      { error: "rate_limited" },
      { status: 429, headers: { ...headers, ...NO_STORE, "Retry-After": "60" } },
    );
  }
  if (rotationFor) return rotateChannelKey(request, db, rotationFor);
  if (originFor) return recordOrigin(request, db, originFor, options);
  if (nameFor) return readOwnName(request, db, nameFor);
  const { method } = request;
  if (id ? method !== "DELETE" && method !== "PATCH" : method !== "GET" && method !== "POST")
    return new Response(null, { status: 405, headers });

  const auth = await authenticate(request, accounts, id !== undefined);
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? failure({ error: "credential_forbidden" }, 403, headers)
      : failure({ error: "session_required" }, 401, headers);
  }
  const allowed = { request, db, accountId: auth.account.accountId, headers, options };
  if (id) return changeEnvironment(allowed, id);
  return method === "GET"
    ? listEnvironments(allowed)
    : registerEnvironment(allowed, config.serviceOrigin);
}

function authenticate(request: Request, accounts: AccountService, changesOne: boolean) {
  // Linking a new Environment changes account trust and rejects short-lived Account JWTs (ADR-0087 §5).
  if (!changesOne) {
    const classes = request.method === "POST" ? SESSION_OR_PAT_CREDENTIAL : ANY_ACCOUNT_CREDENTIAL;
    return authenticateForPolicy(accounts, request, classes);
  }
  // A browser session cookie alone cannot change a link.
  const authorization = request.headers.get("Authorization");
  if (!authorization || !/^Bearer \S+$/i.test(authorization))
    return { ok: false, reason: "unauthenticated" } as const;
  const bearerOnly = { headers: new Headers({ Authorization: authorization }) };
  return authenticateForPolicy(accounts, bearerOnly, ANY_ACCOUNT_CREDENTIAL);
}

async function changeEnvironment(allowed: AccountRequest, id: string): Promise<Response> {
  const { request, db, accountId, headers } = allowed;
  const generation = readEnvironmentLinkETag(request.headers.get("If-Match"));
  if (!generation) return failure({ error: "link_precondition_required" }, 428, headers);
  if (request.method === "DELETE") return removeEnvironment(allowed, id, generation);
  const rename = environmentRenameSchema.safeParse(await readJsonBody(request, MAX_BODY));
  if (!rename.success) return failure({ error: "invalid_request" }, 400, headers);
  const changed = await renameEnvironment(db, accountId, id, generation, rename.data.name);
  if (!changed) return failure({ error: "link_changed" }, 412, headers);
  return new Response(null, { status: 204, headers: { ...headers, ...NO_STORE } });
}

async function removeEnvironment(
  { request, db, accountId, headers, options: { relay } }: AccountRequest,
  id: string,
  generation: string,
): Promise<Response> {
  const condition = readRemovalCondition(new URL(request.url).searchParams);
  if (!condition) return failure({ error: "invalid_request" }, 400, headers);
  const removed = new Response(null, { status: 204, headers: { ...headers, ...NO_STORE } });
  const existing = await findEnvironmentLinkState(db, id);
  if (existing?.accountId !== accountId) return removed;
  if (existing.generation !== generation) return failure({ error: "link_changed" }, 412, headers);
  try {
    // A removal that already started continues, also while the old connection is still open.
    const onlyOffline = condition === "offline" && !existing.unlinking;
    if (!(await relay.fenceLink(id, generation, onlyOffline)))
      return failure({ error: "link_changed" }, 412, headers);
    const result = await beginEnvironmentUnlink(db, accountId, id, generation);
    if (result === "replaced") return failure({ error: "link_changed" }, 412, headers);
    if (result === "disconnect") {
      await relay.disconnectLink(id, generation);
      await finishEnvironmentUnlink(db, accountId, id, generation);
    }
  } catch {
    // An incomplete unlink can resume against the same generation.
    return failure({ error: "unlink_pending" }, 503, headers);
  }
  return removed;
}

async function listEnvironments({
  db,
  accountId,
  headers,
  options: { relay, isCloud, quota, updateBy },
}: AccountRequest): Promise<Response> {
  const rows = await listAccountEnvironments(db, accountId);
  const activeIds = rows.filter((row) => !row.unlinking).map((row) => row.environmentId);
  const statuses = activeIds.length ? await relay.statuses(activeIds) : [];
  const statusById = new Map(
    activeIds.map((environmentId, index) => [environmentId, statuses[index]]),
  );
  // The Service knows its cloud computers itself, also one whose daemon has not reported an origin yet.
  const cloud = new Set<string>();
  for (const { environmentId, origin } of rows)
    if (!origin && (await isCloud(environmentId, accountId))) cloud.add(environmentId);
  const body: AccountEnvironments = {
    quota,
    environments: rows.map((row) => {
      const environment = toListRow(row, statusById.get(row.environmentId));
      if (cloud.has(row.environmentId)) environment.origin = { kind: "cloud" };
      const duplicateOf = findDuplicateOf(row, rows);
      if (duplicateOf) environment.duplicateOf = duplicateOf;
      // Nobody can update a cloud computer by hand, so it never has a day.
      if (updateBy && !environment.origin) environment.updateBy = updateBy;
      return environment;
    }),
  };
  return Response.json(body, { headers: { ...headers, ...NO_STORE } });
}

function toListRow(
  row: AccountEnvironment,
  status: EnvironmentStatus | undefined,
): AccountEnvironments["environments"][number] {
  const certificate =
    !row.unlinking && row.channelKeyCertificate
      ? channelKeyCertificateSchema.safeParse(parseJson(row.channelKeyCertificate))
      : undefined;
  return {
    id: row.environmentId,
    name: shownName(row),
    publicKey: row.publicKey,
    linkedAt: row.linkedAt,
    online: status?.online ?? false,
    latencyMs: status?.latencyMs ?? null,
    lastSeenAt: status?.lastSeenAt === null || !status ? null : new Date(status.lastSeenAt),
    generation: row.generation,
    ...(row.origin && { origin: row.origin }),
    ...(certificate?.success && { channelKeyCertificate: certificate.data }),
  };
}

async function registerEnvironment(
  { request, db, accountId, headers, options: { relay, isCloud, quota } }: AccountRequest,
  serviceOrigin: string,
): Promise<Response> {
  const parsed = environmentLinkRequestSchema.safeParse(await readJsonBody(request, MAX_BODY));
  if (!parsed.success) return failure({ error: "invalid_request" }, 400, headers);
  const { environmentId, publicKey, name, proof, origin, channelKeyCertificate, replaces } =
    parsed.data;
  const proven = await verifyEnvironmentLinkProof({
    serviceOrigin,
    accountId,
    environmentId,
    publicKey,
    origin,
    proof,
  });
  if (
    !proven ||
    (channelKeyCertificate &&
      !(await verifyChannelKeyCertificate(channelKeyCertificate, {
        environmentId,
        identityPin: publicKey,
      })))
  ) {
    return failure({ error: "invalid_proof" }, 400, headers);
  }
  const result = await linkComputer(db, relay, {
    accountId,
    environmentId,
    publicKey,
    origin: await resolveOrigin(isCloud, environmentId, accountId, origin),
    name,
    ...(channelKeyCertificate && { channelKeyCertificate }),
    quota,
    accountCanLink: accountAcceptsRegistration(db, accountId),
    replaces,
  });
  if (typeof result === "object")
    return failure({ error: "computer_active", computer: result }, 409, headers);
  switch (result) {
    case "linked":
      return Response.json({ environmentId }, { headers: { ...headers, ...NO_STORE } });
    case "account_unavailable":
      return failure({ error: "session_required" }, 401, headers);
    case "quota_reached":
      return failure({ error: "quota_reached", quota }, 403, headers);
    case "other_account":
    case "key_changed":
      return failure({ error: "environment_taken", reason: result }, 409, headers);
    case "unlink_pending":
      return failure({ error: "unlink_pending" }, 409, headers);
    case "link_pending":
      return failure({ error: "link_pending" }, 503, headers);
  }
}
