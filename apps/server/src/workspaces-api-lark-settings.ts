import { DESKTOP_WEB_SURFACE_ORIGIN, LARK_CALLBACK_PATH } from "@sigo/accounts/contract";
import {
  configuredProviders,
  cancelLarkSetup,
  confirmLarkSetup,
  larkApp,
  larkSetupStatus,
  replaceLarkSecret,
  restartLarkSetup,
  startLarkSetup,
} from "@sigo/accounts/server";
import { workspaceLarkApps as bindings, workspaces } from "@sigo/workspaces/schema";
import {
  claimWorkspaceAddress,
  nameWorkspaceAddress,
  workspaceAddress,
  liveOwnedWorkspaceExists,
  type LarkPort,
} from "@sigo/workspaces/server";
import { and, isNull, eq, notExists, sql } from "drizzle-orm";

import { verificationReview } from "./lark-verification.ts";
import { larkRisk } from "./workspaces-api-lark-methods.ts";
import type { Context } from "./workspaces-api-lark.ts";

export function larkSettings(
  {
    request,
    db,
    config,
    accounts,
    grants,
  }: Pick<Context, "request" | "db" | "config" | "accounts"> & {
    grants: Context["env"]["WORKSPACE_GRANTS"];
  },
  owner: string,
): LarkPort {
  const binding = (id: string) =>
    db.select({ id: bindings.connectionId }).from(bindings).where(eq(bindings.workspaceId, id));
  const recent = async () => {
    const session = await accounts.authenticateRecentAppSession(request);
    return session?.accountId === owner ? session : undefined;
  };
  const changed = { code: "LARK_REVIEW_CHANGED" } as const;
  // Runs after the app is saved. A failure here must not report the connection as failed,
  // because the attempt is used up: the Owner hears that joining is still off instead.
  const openToCompany = async (id: string) => {
    try {
      const review = await verificationReview(db, id);
      const pending = review?.members.filter((m) => m.status === "pending");
      if (!pending) return false;
      const saved = await grants.getByName(id).verifyLark(id, {
        owner,
        pending: pending.map((m) => m.accountId),
        automatic: true,
      });
      return saved;
    } catch (error) {
      console.error("Automatic joining did not turn on", error);
      return false;
    }
  };
  // The app is connected by now. Without a name the Owner sets up the sign-in link by hand.
  const nameLink = async (id: string, company: string) => {
    try {
      await nameWorkspaceAddress(db, id, owner, company);
    } catch (error) {
      console.error("The sign-in link has no name", error);
    }
  };
  return {
    async read({ id, attempt }) {
      if (attempt) return larkSetupStatus(db, owner, id, attempt);
      const [row] = await binding(id);
      const callback = new URL(LARK_CALLBACK_PATH, config.serviceOrigin).href;
      const address = await workspaceAddress(db, id);
      return { callback, app: row ? await larkApp(db, row.id) : null, ...(address && { address }) };
    },
    async cancel({ id, attempt }) {
      await cancelLarkSetup(db, owner, id, attempt);
      return { cancelled: true };
    },
    async rotate({ id, secret }) {
      const [row] = await binding(id);
      if (!row) return;
      const error = await replaceLarkSecret(
        db,
        config.secret,
        row.id,
        secret,
        liveOwnedWorkspaceExists(db, id, owner),
      );
      return error ? { error, status: 400 } : { saved: true };
    },
    async start({ id, ...data }) {
      if (!(await recent())) return { error: "sign_in_again", status: 403 };
      if ("attempt" in data) {
        const result = await restartLarkSetup(db, config, owner, id, data.attempt);
        return typeof result === "string" ? { error: result, status: 409 } : result;
      }
      const [row] = await binding(id);
      if (row?.id !== data.replace) return { error: "expired", status: 409 };
      if (row && (await larkApp(db, row.id))?.appId === data.appId)
        return { error: "bad_id", status: 400 };
      const client =
        request.headers.get("origin") === DESKTOP_WEB_SURFACE_ORIGIN ? "desktop" : "web";
      const result = await startLarkSetup(db, config, owner, id, client, {
        appId: data.appId,
        secret: data.secret,
        ...(data.replace && { replace: data.replace }),
      });
      return typeof result === "string" ? { error: result, status: 400 } : result;
    },
    async confirm({ id: target, attempt, company, replace, autoJoin }) {
      const session = await recent();
      if (!session) return { error: "sign_in_again", status: 403 };
      const [row] = await binding(target);
      if (row?.id !== replace) return { error: "expired", status: 409 };
      if (row) {
        const saved = await grants.getByName(target).verifyLark(target, {
          owner,
          action: "replace",
          connection: row.id,
          session: session.sessionId,
          attempt,
          company,
        });
        return saved ? { saved: true } : { error: "expired", status: 409 };
      }
      const owned = liveOwnedWorkspaceExists(db, target, owner);
      const error = await confirmLarkSetup(
        db,
        owner,
        target,
        attempt,
        company,
        sql`(${owned} and ${notExists(binding(target))} and ${session.guard})`,
        (guard) =>
          db.insert(bindings).select(
            db
              .select({
                workspaceId: workspaces.id,
                enabledAt: sql<null>`NULL`.as("enabled_at"),
                removeAt: sql<null>`NULL`.as("remove_at"),
                autoJoin: sql<number>`0`.as("auto_join"),
                connectionId: sql<string>`${attempt}`.as("connection_id"),
              })
              .from(workspaces)
              .where(sql`${workspaces.id} = ${target} and ${guard}`),
          ),
      );
      if (error) return { error, status: 409 };
      await nameLink(target, company);
      return { saved: true, ...(autoJoin && { autoJoin: await openToCompany(target) }) };
    },
    async address({ id, address }) {
      const saved = await claimWorkspaceAddress(db, id, owner, address);
      return saved ? { address } : { code: "LARK_ADDRESS_TAKEN" };
    },
    async review({ id }) {
      return verificationReview(db, id);
    },
    async enable({ id, pending }) {
      const saved = await grants.getByName(id).verifyLark(id, { owner, pending });
      return saved ? await verificationReview(db, id) : changed;
    },
    async automatic({ id, autoJoin }) {
      const saved = await grants.getByName(id).verifyLark(id, { owner, autoJoin });
      return saved ? await verificationReview(db, id) : changed;
    },
    async changes({ id }) {
      const [row] = await db.select().from(bindings).where(eq(bindings.workspaceId, id));
      if (!row) return;
      return {
        connection: row.connectionId,
        enabled: row.enabledAt !== null,
        atRisk: (await db.all(larkRisk(row.connectionId, configuredProviders(config)))).length,
        removeAt: row.removeAt,
      };
    },
    async change({ id, ...change }) {
      if (change.action === "disable") {
        const saved = await grants.getByName(id).verifyLark(id, { owner, ...change });
        return saved ? { saved: true } : changed;
      }
      const now = Date.now();
      const removeAt = change.action === "remove" ? now + 7 * 86400000 : null;
      const guard =
        change.action === "remove"
          ? and(
              isNull(bindings.removeAt),
              sql`(select count(*) from (${larkRisk(change.connection, configuredProviders(config))}))=${change.atRisk}`,
            )
          : and(eq(bindings.removeAt, change.removeAt), sql`${bindings.removeAt}>${now}`);
      const [saved] = await db
        .update(bindings)
        .set({ removeAt })
        .where(
          and(
            eq(bindings.workspaceId, id),
            eq(bindings.connectionId, change.connection),
            liveOwnedWorkspaceExists(db, id, owner),
            guard,
          ),
        )
        .returning({ removeAt: bindings.removeAt });
      return saved ?? changed;
    },
  };
}
