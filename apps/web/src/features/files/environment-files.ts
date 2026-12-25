import {
  createFilesClient,
  createFilesTreeModel,
  type FilesChannelClient,
  type FilesTreeModel,
} from "@sigo/files/client";

import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

/** Files of one computer connection. Everything read is in memory only (ADR-0039). */
export interface EnvironmentFiles {
  readonly client: FilesChannelClient;
  /** The folders of a core that the rail shows, with what is open in them. */
  readonly treeOf: (coreId: string) => FilesTreeModel;
  /** Names the computer in query keys, which signing out and losing the computer clear. */
  readonly key: string;
}

const byClient = new WeakMap<EnvironmentClient, EnvironmentFiles>();

/** One per connection. Signing out or losing the computer replaces the connection, and ends this with it. */
export function environmentFiles(environment: EnvironmentClient): EnvironmentFiles {
  const existing = byClient.get(environment);
  if (existing) return existing;
  const { access, rpc, target } = environment;
  const client = createFilesClient({
    rpc,
    onEnd: (reason) => {
      if (reason === "access_revoked" && access)
        void clearWebEnvironment(access, new RemoteAccessRefused("device_revoked"));
    },
  });
  const trees = new Map<string, FilesTreeModel>();
  const created: EnvironmentFiles = {
    client,
    treeOf(coreId) {
      const tree = trees.get(coreId) ?? createFilesTreeModel();
      trees.set(coreId, tree);
      return tree;
    },
    key: environmentKey(target),
  };
  byClient.set(environment, created);
  if (access)
    webAccess.track(access, () => {
      client.dispose();
      for (const tree of trees.values()) tree.clearEnvironment(target.environmentId);
      trees.clear();
    });
  return created;
}
