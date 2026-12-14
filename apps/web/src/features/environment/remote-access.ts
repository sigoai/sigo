import { EnvironmentNotInAccountError } from "./remote-connection.ts";
import { RemoteAccessRefused, type RemoteRefusal } from "./remote-refusal.ts";

export { RemoteAccessRefused, type RemoteRefusal } from "./remote-refusal.ts";

export function remoteRefusal(error: unknown): RemoteRefusal | undefined {
  if (error instanceof RemoteAccessRefused) return error.reason;
  if (error instanceof EnvironmentNotInAccountError) return "not_in_account";
}
