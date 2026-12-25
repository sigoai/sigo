import { relayLinkSchema, type RelayLink } from "@sigo/relay/contract";
import { findEnvironmentLinkState } from "@sigo/relay/server";

import { openDatabase } from "./database.ts";

const ACTIVE_LINK = "activeLink";
const INITIALIZED = "initializedLink";
const SUPERSEDED_LINK = "supersededLink";

/**
 * An Environment cannot be relinked until the API receives the previous fence acknowledgement.
 * The generation is an opaque ID. Persisting each fence makes late publish and backfill calls
 * harmless without using a clock or trying to order generation IDs.
 */
export class LinkFence {
  readonly #storage: DurableObjectStorage;
  readonly #db: D1Database;
  #loading: Promise<void> | undefined;

  constructor(storage: DurableObjectStorage, db: D1Database) {
    this.#storage = storage;
    this.#db = db;
  }

  current(): RelayLink | undefined {
    return this.#storage.kv.get<RelayLink>(ACTIVE_LINK);
  }

  isFenced(generation: string): boolean {
    return this.#storage.kv.get(`fenced:${generation}`) === true;
  }

  publish(link: RelayLink): boolean {
    const parsed = relayLinkSchema.safeParse(link);
    if (!parsed.success) throw new Error("Invalid Relay link state.");
    if (this.isFenced(link.generation)) return false;
    const current = this.current();
    if (current) {
      return (
        current.generation === link.generation &&
        current.accountId === link.accountId &&
        current.publicKey === link.publicKey
      );
    }
    this.#storage.transactionSync(() => {
      this.#storage.kv.put(ACTIVE_LINK, parsed.data);
      this.#storage.kv.put(INITIALIZED, true);
      this.#storage.kv.delete(SUPERSEDED_LINK);
    });
    return true;
  }

  /** Remember that another Environment took the place of this fenced link, until this Environment is linked again. */
  supersede(link: RelayLink) {
    const superseded = relayLinkSchema.parse(link);
    if (!this.current()) this.#storage.kv.put(SUPERSEDED_LINK, superseded);
  }

  superseded(): RelayLink | undefined {
    return this.#storage.kv.get<RelayLink>(SUPERSEDED_LINK);
  }

  fence(generation: string, admissionClosed = false) {
    this.#storage.transactionSync(() => {
      this.#storage.kv.put(`fenced:${generation}`, true);
      if (admissionClosed) this.#storage.kv.put(INITIALIZED, true);
      if (this.current()?.generation === generation) this.#storage.kv.delete(ACTIVE_LINK);
    });
  }

  async initialize(environmentId: string): Promise<void> {
    if (this.#storage.kv.get(INITIALIZED)) return;
    this.#loading ??= this.#seed(environmentId).finally(() => {
      this.#loading = undefined;
    });
    await this.#loading;
  }

  async #seed(environmentId: string) {
    const link = await findEnvironmentLinkState(openDatabase(this.#db), environmentId);
    if (link && !link.unlinking) this.publish(link);
  }
}
