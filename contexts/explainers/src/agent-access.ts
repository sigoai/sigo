import type { SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";

import {
  EXPLAINER_AGENT_GUIDANCE,
  type ExplainerAgentRead,
  type ExplainerPublicRequest,
  type ExplainerPublicRequestInput,
  type ExplainerPublicRequestKey,
  type ExplainerReadActor,
  type ExplainerReadReceipt,
} from "./agent-access-contract.ts";
import {
  hasPublicRequest,
  listExplainerReadReceipts,
  listPublicRequests,
  readPublicRequest,
  settlePublicRequest,
  writeExplainerReadReceipt,
  writePublicRequest,
} from "./agent-access-store.ts";
import type {
  ExplainerHistoryDays,
  ExplainerSummary,
  ExplainerVersion,
  ExplainerVersionKey,
} from "./contract.ts";
import type { ExplainerResult } from "./server.ts";

interface Options {
  sqlite: SqliteStore;
  sync: SyncStore;
  current: (id: string) => ExplainerSummary | undefined;
  isDeleting: () => boolean;
  sourceChanges: (key: ExplainerVersionKey, days: ExplainerHistoryDays) => number | null;
  exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
  version: (
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ) => Promise<ExplainerResult<ExplainerVersion>>;
}

export class ExplainerAgentAccess {
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
  }

  requestPublicLink(
    input: ExplainerPublicRequestInput,
  ): Promise<ExplainerResult<ExplainerPublicRequest>> {
    return this.options.exclusive(async () => {
      this.options.sync.ensureMigrated();
      const summary = this.options.current(input.id);
      if (!summary) return { ok: false, code: "NOT_FOUND" };
      if (summary.version !== input.version) return { ok: false, code: "VERSION_CONFLICT" };
      const prior = readPublicRequest(this.options.sqlite, input.id);
      if (prior?.version === input.version) return { ok: true, value: prior };
      if (hasPublicRequest(this.options.sqlite, input))
        return { ok: false, code: "VERSION_CONFLICT" };
      const value = {
        ...input,
        title: summary.title,
        thumbnail: summary.thumbnail === 1,
        createdAt: Date.now(),
      };
      await this.options.sync.write(value.createdAt, (system) => writePublicRequest(system, value));
      return { ok: true, value };
    });
  }

  listPublicRequests(): ExplainerPublicRequest[] {
    this.options.sync.ensureMigrated();
    return this.options.isDeleting() ? [] : listPublicRequests(this.options.sqlite);
  }

  declinePublicRequest(input: ExplainerPublicRequestKey): Promise<ExplainerResult<null>> {
    return this.options.exclusive(async () => {
      this.options.sync.ensureMigrated();
      const prior = readPublicRequest(this.options.sqlite, input.id);
      if (prior?.requestId !== input.requestId || prior.version !== input.version)
        return { ok: false, code: "VERSION_CONFLICT" };
      await this.options.sync.write(Date.now(), (system) => settlePublicRequest(system, input.id));
      return { ok: true, value: null };
    });
  }

  inspect(id: string): ExplainerSummary | undefined {
    this.options.sync.ensureMigrated();
    return this.options.current(id);
  }

  readForAgent(
    id: string,
    requestedVersion: number | undefined,
    days: ExplainerHistoryDays,
    actor: Extract<ExplainerReadActor, { kind: "native" }>,
  ): Promise<ExplainerResult<ExplainerAgentRead>> {
    return this.options.exclusive(async () => {
      this.options.sync.ensureMigrated();
      const summary = this.options.current(id);
      if (!summary) return { ok: false, code: "NOT_FOUND" };
      const version = requestedVersion ?? summary.version;
      const result = await this.options.version({ id, version }, days);
      if (!result.ok) return result;
      const { title, html, origin } = result.value;
      const receiptId = crypto.randomUUID();
      writeExplainerReadReceipt(this.options.sqlite, {
        receiptId,
        id,
        version,
        actor,
        readAt: Date.now(),
      });
      return {
        ok: true,
        value: {
          id,
          version,
          title,
          html,
          receiptId,
          provenance: {
            authorship: "ai",
            commit: origin?.repository?.commit ?? null,
            changedFiles: this.options.sourceChanges({ id, version }, days),
            guidance: EXPLAINER_AGENT_GUIDANCE,
          },
        },
      };
    });
  }

  listReadReceipts(id: string): ExplainerReadReceipt[] {
    this.options.sync.ensureMigrated();
    return this.options.current(id) ? listExplainerReadReceipts(this.options.sqlite, id) : [];
  }
}
