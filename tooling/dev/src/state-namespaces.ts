// Migration namespaces of the Host daemon state, and the database file that holds each of them.
// Unit tests compare the namespaces with `crates/sigo-store/migrations.lock`.

interface StateDatabase {
  readonly file: string;
  /** Namespace -> what is lost when the file is deleted. */
  readonly namespaces: Readonly<Record<string, string>>;
}

const STATE_DATABASES: readonly StateDatabase[] = [
  {
    file: "bots.sqlite",
    namespaces: {
      bots: "Bots with their conversations and tasks",
      "chat-apps": "chat accounts, pairings and pending deliveries",
      connectors: "connections to other services",
      "model-access": "model providers and their keys",
      routines: "Routines",
      skills: "Skills",
      tasks: "the Tasks of this computer",
    },
  },
  { file: "access.sqlite", namespaces: { access: "trusted devices and their sessions" } },
  {
    file: "environment.sqlite",
    namespaces: { environment: "the identity, account link and selected core of this instance" },
  },
  { file: "inbox.sqlite", namespaces: { inbox_marks: "read, snoozed and muted Inbox marks" } },
  {
    file: "notifications.sqlite",
    namespaces: { notifications: "push registrations and notification settings" },
  },
  {
    file: "workspace-replica.sqlite",
    namespaces: {
      workspace_replica: "the local copy of Workspaces and edits that are not synced yet",
    },
  },
  {
    file: "explainer-outbox.sqlite",
    namespaces: { "explainer-outbox": "Explainers that wait to be published" },
  },
];

export const STATE_NAMESPACES: readonly string[] = STATE_DATABASES.flatMap(({ namespaces }) =>
  Object.keys(namespaces),
).toSorted();

/** The databases that hold these namespaces, each once, or undefined when one is unknown. */
export function databasesOf(namespaces: readonly string[]): StateDatabase[] | undefined {
  const databases = new Set<StateDatabase>();
  for (const namespace of namespaces) {
    const database = STATE_DATABASES.find((entry) => Object.hasOwn(entry.namespaces, namespace));
    if (!database) return undefined;
    databases.add(database);
  }
  return [...databases];
}

/** One line per namespace: a reset deletes the whole file, so all of them are lost together. */
export function describeContents(database: StateDatabase): string[] {
  return Object.entries(database.namespaces).map(([name, contents]) => `${name}: ${contents}`);
}
