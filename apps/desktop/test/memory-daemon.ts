import {
  createDaemonRpcServer,
  EnvironmentService,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import {
  createMemoryCarrierPair,
  openLocalSession,
  type Carrier,
  type Session,
} from "@sigo/secure-channel";

import { UnixSocketSecurityError } from "../src/unix-socket-path.ts";

export interface MemoryHello {
  readonly host?: "cli" | "desktop";
  readonly pid: number;
  /** Release the daemon reports in `Hello`. */
  readonly version?: string;
}

/** In-memory Host daemon: `openCarrier` connects while it listens and fails as a missing socket otherwise. */
export class MemoryDaemon {
  /** Every dial, accepted or not. */
  attempts = 0;
  /** Accepted connections. */
  accepted = 0;
  failure: () => Error = () =>
    new UnixSocketSecurityError("missing", "/daemon.sock", "Native socket missing.");
  #sessions = new Set<Session>();
  #setup: ((rpc: DaemonRpcServer, session: Session) => void) | undefined;

  serve({ host = "cli", pid, version = "1.0.0" }: MemoryHello): void {
    const daemon = {
      environmentId: "env-memory",
      appVersion: version,
      protocolVersions: [1],
      features: [],
      pid,
      startedAtMs: 1_700_000_000_000 + pid,
      host,
    };
    this.listen((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => ({
        protocolVersion: 1,
        appVersion: version,
        features: [],
        daemon,
        degraded: [],
      }));
      rpc.handleUnary(EnvironmentService.method.status, () => ({
        daemon,
        linkState: "not_linked",
        serviceOrigin: "",
        trustedDevices: 0,
        workbenchOrigin: "",
        degraded: [],
      }));
    });
  }

  listen(setup: (rpc: DaemonRpcServer, session: Session) => void): void {
    this.#setup = setup;
  }

  /** Close every connection, as the socket EOF of an exiting daemon does. */
  drop(): void {
    for (const session of this.#sessions) session.close();
    this.#sessions.clear();
  }

  stop(): void {
    this.#setup = undefined;
    this.drop();
  }

  readonly openCarrier = async (): Promise<Carrier> => {
    this.attempts += 1;
    const setup = this.#setup;
    if (!setup) throw this.failure();
    this.accepted += 1;
    const [client, server] = createMemoryCarrierPair();
    void openLocalSession(server, "responder").then((session) => {
      this.#sessions.add(session);
      setup(createDaemonRpcServer(session), session);
    });
    return client;
  };
}
