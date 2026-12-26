import type { ConnectionGrantLevel } from "@sigo/connectors/contract";
import {
  connectorKeyOf,
  type BotConnectionRow,
  type ConnectionRow,
} from "@sigo/connectors/headless";
import { useState } from "react";

import type { BotConnectorsApi } from "./connectors-api.ts";
import type { MadeConnection } from "./dialog/use-connector-dialog.ts";

/** What was just changed on a row. It can be taken back until the page is left. */
export type ConnectorChange =
  | { readonly kind: "turnedOff"; readonly level: ConnectionGrantLevel }
  /** Another account of the service went off for it. */
  | { readonly kind: "replaced"; readonly other: BotConnectionRow };

interface Moment {
  readonly changes: ReadonlyMap<string, ConnectorChange>;
  /** The row whose last change was not kept. */
  readonly failed: string | undefined;
  /** The row that a sign-in or `Turn on` has just added. */
  readonly fresh: string | undefined;
  /** Said by a screen reader; there is no toast. */
  readonly said: string;
}

const NOTHING: Moment = { changes: new Map(), failed: undefined, fresh: undefined, said: "" };

const FRESH_MS = 2_000;

/**
 * Changes of what a Bot may do with the connections of its computer. Each happens at once and its
 * row offers `Undo` (decision 0209).
 */
export function useConnectorChanges(
  api: BotConnectorsApi,
  rows: readonly BotConnectionRow[],
  botName: string,
) {
  const [moment, setMoment] = useState(NOTHING);

  function apply(
    connectionId: string,
    level: ConnectionGrantLevel,
    change: ConnectorChange | undefined,
  ) {
    const before = moment;
    setMoment({
      ...NOTHING,
      changes: withChange(moment.changes, connectionId, change),
      said: "",
    });
    api.setGrant.mutate(
      { connectionId, level },
      { onError: () => setMoment({ ...before, fresh: undefined, failed: connectionId }) },
    );
  }

  function changeLevel(row: BotConnectionRow, level: ConnectionGrantLevel) {
    apply(
      row.connection.id,
      level,
      level === "off" ? { kind: "turnedOff", level: row.level } : undefined,
    );
  }

  function turnOn(row: BotConnectionRow) {
    const other = rows.find(
      (item) =>
        item.level !== "off" &&
        item.connection.id !== row.connection.id &&
        connectorKeyOf(item.connection) === connectorKeyOf(row.connection),
    );
    apply(row.connection.id, "write", other && { kind: "replaced", other });
    light(row.connection.id, `${row.name} is on. ${botName} can read and write.`);
  }

  function undo(row: ConnectionRow, change: ConnectorChange) {
    const { id } = row.connection;
    if (change.kind === "turnedOff") {
      apply(id, change.level, undefined);
      return;
    }
    // Turning the first account on again turns this one off.
    apply(change.other.connection.id, change.other.level, undefined);
    setMoment((now) => ({ ...now, changes: withChange(now.changes, id, undefined) }));
  }

  /** A sign-in ended well. */
  function made({ connection, replaced }: MadeConnection, name: string) {
    setMoment((now) => ({
      ...now,
      failed: undefined,
      changes: withChange(
        now.changes,
        connection.id,
        replaced && { kind: "replaced", other: replaced },
      ),
    }));
    light(connection.id, `${name} is connected. ${botName} can use it.`);
  }

  function light(connectionId: string, said: string) {
    setMoment((now) => ({ ...now, fresh: connectionId, said }));
    setTimeout(
      () => setMoment((now) => (now.fresh === connectionId ? { ...now, fresh: undefined } : now)),
      FRESH_MS,
    );
  }

  return { ...moment, changeLevel, turnOn, undo, made };
}

function withChange(
  changes: ReadonlyMap<string, ConnectorChange>,
  connectionId: string,
  change: ConnectorChange | undefined,
): ReadonlyMap<string, ConnectorChange> {
  const next = new Map(changes);
  if (change) next.set(connectionId, change);
  else next.delete(connectionId);
  return next;
}
