import type { PendingApproval } from "@sigo/access/contract";
import { DaemonRpcError, StatusCode, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { decideDeviceApproval, listTrustedDevices } from "@sigo/environment/client";

/**
 * Answers a device's request. A computer on Environment protocol 1 ignores the code in an approval and
 * approves whatever the device asks at that moment, so the request is read again first: when the device
 * shows another code by now, nothing is approved. A current computer checks the code itself as well.
 */
export async function decideApproval(
  rpc: DaemonRpcClient,
  asked: PendingApproval,
  decision: "approve" | "deny",
): Promise<void> {
  if (decision === "approve") {
    const { approvals } = await listTrustedDevices(rpc);
    const unchanged = approvals.some(
      ({ deviceId, code, expiresAt }) =>
        deviceId === asked.deviceId && code === asked.code && expiresAt === asked.expiresAt,
    );
    if (!unchanged)
      throw new DaemonRpcError(StatusCode.NOT_FOUND, "", "The device no longer asks this.");
  }
  await decideDeviceApproval(rpc, asked, decision);
}
