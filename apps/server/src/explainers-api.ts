import {
  accountAcceptsRegistration,
  evaluateCredential,
  SESSION_ONLY_CREDENTIAL,
  SESSION_OR_JWT_CREDENTIAL,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import { readAccountPlan } from "@sigo/cloud-environments/server";
import {
  EXPLAINER_AVAILABILITY_PATH,
  EXPLAINER_SEARCH_PATH,
  EXPLAINER_SYNC_PATH,
  EXPLAINER_SYNC_PROTOCOL,
  EXPLAINERS_PATH,
  FOLLOW_UPS_PATH_PATTERN,
  MAX_EXPLAINER_HTML_BYTES,
  type ExplainerHistoryDays,
} from "@sigo/explainers/contract";
import { handleExplainersRequest, handleFollowUpRequest } from "@sigo/explainers/server";
import { sql } from "drizzle-orm";

import {
  bearerAuthRequest,
  isAllowedAccountSyncOrigin,
  readWebSocketCredential,
} from "./account-sync-auth.ts";
import { isActiveAccountLink } from "./cloud-api-support.ts";
import type { Database } from "./database.ts";
import { handleExplainerDelivery, EXPLAINER_DELIVERY_PATH } from "./explainer-delivery-api.ts";
import { accountWorkspaceExplainerBytes } from "./explainer-departures.ts";
import { handleNativeExplainerRequest } from "./explainer-native-api.ts";
import { handlePublicLink, PUBLIC_LINK_PATH } from "./explainer-public-api.ts";
import { handleExplainerSharing, searchSharedExplainers } from "./explainer-sharing-api.ts";
import {
  handleSourceComparison,
  SOURCE_COMPARISON_PATH,
} from "./explainer-source-comparison-api.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import { readBoundedText } from "./request-body.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { rateLimitedResponse } from "./workspaces-api-shared.ts";

// Allow JSON escaping on the wire in addition to the HTML byte limit enforced by the contract.
const MAX_JSON_PUBLICATION_BYTES = MAX_EXPLAINER_HTML_BYTES * 2 + 512 * 1024;

const EXPLAINER_RATE_LIMIT: RateLimitRule = {
  bucket: "explainers",
  max: 120,
  windowSeconds: 60,
};

export async function handleExplainersApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    stores: DurableObjectNamespace<ExplainerStore>;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
    enabled: boolean;
    publicOrigin: string | undefined;
  },
): Promise<Response> {
  const { db, accounts, config, stores } = deps;
  const cors = new WebCors(config.webOrigin);
  function respond(response: Response) {
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set(
      "Content-Security-Policy",
      "sandbox; default-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    headers.set("X-DNS-Prefetch-Control", "off");
    return cors.apply(request, new Response(response.body, { status: response.status, headers }));
  }

  if (!deps.enabled) return respond(new Response(null, { status: 404 }));
  if (request.method === "OPTIONS") {
    return cors.preflight(request, {
      methods: "GET, POST, PUT, DELETE",
      headers: "Authorization, Content-Type",
    });
  }
  if (!(await accounts.consumeRateLimit(request, EXPLAINER_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }

  async function accountIsActive(accountId: string): Promise<boolean> {
    const check = await db.get<{ eligible: number }>(
      sql`SELECT ${accountAcceptsRegistration(db, accountId)} AS eligible`,
    );
    return check?.eligible === 1;
  }

  const pathname = new URL(request.url).pathname;
  const native = await handleNativeExplainerRequest(
    request,
    db,
    stores,
    Boolean(deps.publicOrigin),
  );
  if (native) return respond(native);
  if (pathname === EXPLAINER_SYNC_PATH) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return respond(new Response(null, { status: 426 }));
    if (!isAllowedAccountSyncOrigin(config.webOrigin, request.headers.get("Origin")))
      return respond(new Response(null, { status: 403 }));
    const token = readWebSocketCredential(request, EXPLAINER_SYNC_PROTOCOL);
    const accountId = token && (await accounts.authenticate(bearerAuthRequest(token)))?.accountId;
    if (!accountId || !(await accountIsActive(accountId)))
      return respond(new Response(null, { status: 401 }));
    return stores.getByName(accountId).fetch(request);
  }

  const delivery = EXPLAINER_DELIVERY_PATH.exec(pathname);
  if (delivery)
    return respond(
      await handleExplainerDelivery(request, delivery, {
        db,
        stores,
        accountIsActive,
        historyDays,
      }),
    );

  const auth = await accounts.authenticate(request);
  const accountId = auth?.accountId;
  if (!accountId || !(await accountIsActive(accountId))) {
    return respond(
      Response.json(
        { code: "UNAUTHORIZED", message: "Sign in to read Explainers" },
        { status: 401 },
      ),
    );
  }

  // Search, sharing, comments, and public links refuse a personal access token and any JWT it minted (ADR-0075).
  const interactive = evaluateCredential(auth, SESSION_OR_JWT_CREDENTIAL).ok;
  if (pathname === EXPLAINER_SEARCH_PATH && !interactive)
    return respond(new Response(null, { status: 403 }));

  const receiptId = /^\/v1\/explainers\/([0-9a-f-]{36})\/read-receipts$/i.exec(pathname)?.[1];
  if (receiptId && request.method === "GET") {
    if (!evaluateCredential(auth, SESSION_ONLY_CREDENTIAL, { appSessionOnly: true }).ok)
      return respond(Response.json({ code: "APP_SESSION_REQUIRED" }, { status: 403 }));
    return respond(
      Response.json({ items: await stores.getByName(accountId).listReadReceipts(receiptId) }),
    );
  }

  const publicId = PUBLIC_LINK_PATH.exec(pathname)?.[1];
  if (publicId)
    return respond(
      await handlePublicLink(request, {
        id: publicId,
        origin: deps.publicOrigin,
        webOrigin: config.webOrigin,
        db,
        store: stores.getByName(accountId),
        accountId,
        interactive,
        appSession: evaluateCredential(auth, SESSION_OR_JWT_CREDENTIAL, { appSessionOnly: true })
          .ok,
      }),
    );

  if (request.method === "GET" && pathname === EXPLAINER_AVAILABILITY_PATH)
    return respond(new Response(null, { status: 204 }));

  const sharing = await handleExplainerSharing(request, {
    db,
    stores,
    accountId,
    interactive,
    workspaceStore: deps.workspaceStore,
    historyDays,
  });
  if (sharing) return respond(sharing);

  const store = stores.getByName(accountId);
  const comparison = SOURCE_COMPARISON_PATH.exec(pathname);
  if (comparison)
    return respond(
      await handleSourceComparison(request, store, comparison, await historyDays(accountId)),
    );
  if (FOLLOW_UPS_PATH_PATTERN.test(pathname)) {
    let followUpRequest = request;
    if (request.method === "POST") {
      const body = await readBoundedText(request, 48 * 1024);
      if (body === undefined)
        return respond(Response.json({ code: "PAYLOAD_TOO_LARGE" }, { status: 413 }));
      followUpRequest = new Request(request, { method: "POST", body });
    }
    return respond(
      await handleFollowUpRequest(followUpRequest, {
        list: (id) => store.listFollowUps(id),
        async enqueue(input, mode) {
          if (!(await isActiveAccountLink(db, input.environmentId, accountId)))
            return { ok: false, code: "COMPUTER_UNAVAILABLE" };
          return store.enqueueFollowUp(input, mode, await historyDays(accountId));
        },
        withdraw: (input) => store.withdrawFollowUp(input),
        markRead: (input) => store.markFollowUpRead(input),
        postComment: async (input) =>
          store.postFollowUpComment(input, await historyDays(accountId)),
      }),
    );
  }

  let boundedRequest = request;
  if (request.method === "POST") {
    const limit = pathname === EXPLAINERS_PATH ? MAX_JSON_PUBLICATION_BYTES : 4096;
    const body = await readBoundedText(request, limit);
    if (body === undefined) {
      return respond(
        Response.json(
          {
            code: "HTML_TOO_LARGE",
            message: "The JSON upload exceeds the Explainer request limit",
          },
          { status: 413 },
        ),
      );
    }
    boundedRequest = new Request(request, { method: "POST", body: body || null });
  }
  async function historyDays(id: string): Promise<ExplainerHistoryDays> {
    const { plan } = await readAccountPlan(db, id);
    return plan === "max" ? null : plan === "pro" ? 90 : 7;
  }
  return respond(
    await handleExplainersRequest(boundedRequest, {
      async list() {
        const own = await store.list();
        if (!own.ok) return own;
        const workspaceBytes = await accountWorkspaceExplainerBytes(
          db.$client,
          deps.workspaceStore,
          accountId,
        );
        return { ok: true, value: { ...own.value, bytes: own.value.bytes + workspaceBytes } };
      },
      async search(query) {
        const [own, shared] = await Promise.all([
          store.search(query),
          searchSharedExplainers(
            { db, stores, accountId, workspaceStore: deps.workspaceStore, historyDays },
            query,
          ),
        ]);
        if (!own.ok) return own;
        return { ok: true, value: { hits: [...own.value.hits, ...shared].slice(0, 30) } };
      },
      thumbnail: async (input) => store.thumbnail(input, await historyDays(accountId)),
      recordUse: (id) => store.recordUse(id),
      delete: (id) => store.delete(id),
      recover: (input) => store.recover(input),
      async publish(input) {
        const environmentId = input.origin?.environmentId;
        const retainComputerOrigin =
          environmentId !== undefined && (await isActiveAccountLink(db, environmentId, accountId));
        return store.publish({ ...input, retainComputerOrigin });
      },
      version: async (key) => store.version(key, await historyDays(accountId)),
      history: async (id) => store.history(id, await historyDays(accountId)),
      restoreVersion: async (input) => store.restoreVersion(input, await historyDays(accountId)),
    }),
  );
}
