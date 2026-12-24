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
  verifyChannelKeyCertificate,
  type AccountEnvironments,
  type EnvironmentLinkError,
  type EnvironmentName,
  type EnvironmentOrigin,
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

function failure(error: EnvironmentLinkError, status: number, headers: Record<string, string>) {
  return Response.json(error, { status, headers: { ...headers, "Cache-Control": "no-store" } });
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
  const headers = { "Cache-Control": "no-store" };
  if (!link || link.unlinking) return new Response(null, { status: 404, headers });
  const verified = await verifyChannelKeyCertificate(payload.data, {
    environmentId,
    identityPin: link.publicKey,
  });
  if (!verified) return failure({ error: "invalid_proof" }, 400, {});
  await rotateEnvironmentChannelKey(db, verified.certificate, link);
  return new Response(null, { status: 204, headers });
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
  const link = await findEnvironmentLinkState(db, environmentId);
  const headers = { "Cache-Control": "no-store" };
  if (!link || link.unlinking) return new Response(null, { status: 404, headers });
  const signed = await verifyEnvironmentRequest({
    publicKey: link.publicKey,
    method: request.method,
    path: new URL(request.url).pathname,
    authorization: request.headers.get("Authorization"),
    body,
  });
  if (!signed) return failure({ error: "invalid_proof" }, 401, {});
  const report = environmentOriginReportSchema.safeParse(parseJson(body));
  if (!report.success) return failure({ error: "invalid_request" }, 400, {});
  if (report.data.accountId !== link.accountId) return new Response(null, { status: 404, headers });
  const origin = await resolveOrigin(isCloud, environmentId, link.accountId, report.data.origin);
  try {
    const recorded = await reportEnvironmentOrigin(db, relay, { ...link, environmentId }, origin);
    return new Response(null, { status: recorded ? 204 : 404, headers });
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
  const link = await findEnvironmentLinkState(db, environmentId);
  const headers = { "Cache-Control": "no-store" };
  if (!link || link.unlinking) return new Response(null, { status: 404, headers });
  const signed = await verifyEnvironmentRequest({
    publicKey: link.publicKey,
    method: request.method,
    path: new URL(request.url).pathname,
    authorization: request.headers.get("Authorization"),
    body: "",
  });
  if (!signed) return failure({ error: "invalid_proof" }, 401, {});
  const body: EnvironmentName = { name: shownName({ environmentId, name: link.name }) };
  return Response.json(body, { headers });
}

export async function handleAccountEnvironments(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: RelayDatabase,
  options: AccountEnvironmentOptions,
): Promise<Response> {
  const { relay, isCloud, quota, updateBy } = options;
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
      {
        status: 429,
        headers: { ...headers, "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  if (rotationFor) return rotateChannelKey(request, db, rotationFor);
  if (originFor) return recordOrigin(request, db, originFor, options);
  if (nameFor) return readOwnName(request, db, nameFor);
  if (
    id
      ? request.method !== "DELETE" && request.method !== "PATCH"
      : request.method !== "GET" && request.method !== "POST"
  )
    return new Response(null, { status: 405, headers });

  const authorization = request.headers.get("Authorization");
  const authRequest = id
    ? authorization && /^Bearer \S+$/i.test(authorization)
      ? { headers: new Headers({ Authorization: authorization }) }
      : undefined
    : request;
  // Linking a new Environment changes account trust and rejects short-lived Account JWTs (ADR-0087 §5).
  const allowedClasses =
    !id && request.method === "POST" ? SESSION_OR_PAT_CREDENTIAL : ANY_ACCOUNT_CREDENTIAL;
  const auth = authRequest
    ? await authenticateForPolicy(accounts, authRequest, allowedClasses)
    : ({ ok: false, reason: "unauthenticated" } as const);
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? failure({ error: "credential_forbidden" }, 403, headers)
      : failure({ error: "session_required" }, 401, headers);
  }
  const accountId = auth.account.accountId;

  if (id) {
    const generation = readEnvironmentLinkETag(request.headers.get("If-Match"));
    if (!generation) return failure({ error: "link_precondition_required" }, 428, headers);
    if (request.method === "PATCH") {
      const rename = environmentRenameSchema.safeParse(await readJsonBody(request, MAX_BODY));
      if (!rename.success) return failure({ error: "invalid_request" }, 400, headers);
      const changed = await renameEnvironment(db, accountId, id, generation, rename.data.name);
      if (!changed) return failure({ error: "link_changed" }, 412, headers);
      return new Response(null, {
        status: 204,
        headers: { ...headers, "Cache-Control": "no-store" },
      });
    }
    const existing = await findEnvironmentLinkState(db, id);
    if (existing?.accountId === accountId) {
      if (existing.generation !== generation)
        return failure({ error: "link_changed" }, 412, headers);
      try {
        await relay.fenceLink(id, generation);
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
    }
    return new Response(null, {
      status: 204,
      headers: { ...headers, "Cache-Control": "no-store" },
    });
  }

  if (request.method === "GET") {
    const rows = await listAccountEnvironments(db, accountId);
    const activeIds = rows.filter((row) => !row.unlinking).map((row) => row.environmentId);
    const statuses = activeIds.length ? await relay.statuses(activeIds) : [];
    const statusById = new Map(
      activeIds.map((environmentId, index) => [environmentId, statuses[index]]),
    );
    const outdated = new Set<string>();
    if (updateBy)
      for (const { environmentId, origin } of rows)
        // Nobody can update a cloud computer by hand, so it never has a day.
        if (!origin && !(await isCloud(environmentId, accountId))) outdated.add(environmentId);
    const body: AccountEnvironments = {
      quota,
      environments: rows.map((row) => {
        const status = statusById.get(row.environmentId);
        const certificate =
          !row.unlinking && row.channelKeyCertificate
            ? channelKeyCertificateSchema.safeParse(parseJson(row.channelKeyCertificate))
            : undefined;
        const environment: AccountEnvironments["environments"][number] = {
          id: row.environmentId,
          name: shownName(row),
          publicKey: row.publicKey,
          linkedAt: row.linkedAt,
          online: status?.online ?? false,
          latencyMs: status?.latencyMs ?? null,
          lastSeenAt: status?.lastSeenAt === null || !status ? null : new Date(status.lastSeenAt),
          generation: row.generation,
        };
        if (row.origin) environment.origin = row.origin;
        const duplicateOf = findDuplicateOf(row, rows);
        if (duplicateOf) environment.duplicateOf = duplicateOf;
        if (updateBy && outdated.has(row.environmentId)) environment.updateBy = updateBy;
        if (certificate?.success) environment.channelKeyCertificate = certificate.data;
        return environment;
      }),
    };
    return Response.json(body, { headers: { ...headers, "Cache-Control": "no-store" } });
  }

  const parsed = environmentLinkRequestSchema.safeParse(await readJsonBody(request, MAX_BODY));
  if (!parsed.success) return failure({ error: "invalid_request" }, 400, headers);
  const { environmentId, publicKey, name, proof, origin, channelKeyCertificate, replaces } =
    parsed.data;
  const proven = await verifyEnvironmentLinkProof({
    serviceOrigin: config.serviceOrigin,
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
  if (result === "account_unavailable") return failure({ error: "session_required" }, 401, headers);
  if (result === "quota_reached") return failure({ error: "quota_reached", quota }, 403, headers);
  if (result === "other_account" || result === "key_changed")
    return failure({ error: "environment_taken", reason: result }, 409, headers);
  if (result === "unlink_pending") return failure({ error: "unlink_pending" }, 409, headers);
  if (result === "link_pending") return failure({ error: "link_pending" }, 503, headers);
  return Response.json({ environmentId }, { headers: { ...headers, "Cache-Control": "no-store" } });
}
