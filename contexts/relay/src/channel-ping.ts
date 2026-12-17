import { createDaemonRpcClient, EnvironmentService } from "@sigo/daemon-protocol";
import type { Session } from "@sigo/secure-channel";

/** Execute typed `EnvironmentService/Ping` over a live mux session without attaching server-stream hooks. */
export async function pingChannelSession(
  session: Session,
  signal?: AbortSignal,
  deadlineMs?: number,
): Promise<void> {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    await rpc.unary(
      EnvironmentService.method.ping,
      {},
      {
        priority: "control",
        ...(signal && { signal }),
        ...(deadlineMs !== undefined && { deadlineMs }),
      },
    );
  } finally {
    rpc.dispose();
  }
}
