import type { PendingApproval, TrustedDevice, TrustedDevices } from "@sigo/access/contract";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { ApprovalBanner, ApprovalPolicySwitch } from "./approval-views.tsx";
import { DeviceList, deviceLine, NewDeviceBanner } from "./device-views.tsx";
import { RevokedDevices } from "./revoked-devices.tsx";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

const phone: TrustedDevice = {
  id: "dev-phone-1",
  name: "Pixel 8",
  kind: "phone",
  addedVia: "account",
  addedAt: NOW - 60_000,
  lastActiveAt: NOW - 30_000,
  online: true,
  confirmed: false,
};

const browserDevice: TrustedDevice = {
  id: "dev-browser-1",
  name: "Chrome",
  kind: "browser",
  addedVia: "account",
  addedAt: NOW - 86_400_000,
  lastActiveAt: NOW - 3 * 86_400_000,
  online: false,
  confirmed: true,
};

const approvalRequest: PendingApproval = {
  deviceId: "dev-tablet-1",
  name: "iPad Air",
  kind: "tablet",
  code: "K7QM-2XFD",
  expiresAt: NOW + 9 * 60_000,
};

describe("DeskDevices views", () => {
  test("NewDeviceBanner confirms or revokes at once, without a confirmation dialog", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onRevoke = vi.fn();
    render(
      <NewDeviceBanner device={phone} pending={false} onConfirm={onConfirm} onRevoke={onRevoke} />,
    );

    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent(
      "Pixel 8 just connected to this computer through your account" +
        "If it wasn't you, revoke it now. It loses access right away",
    );
    const confirm = screen.getByRole("button", { name: "That's me" });
    const revoke = screen.getByRole("button", { name: "Not me, revoke" });
    expect(confirm).toHaveAttribute("data-variant", "ghost");
    expect(revoke).toHaveAttribute("data-variant", "secondary");

    await user.click(confirm);
    await user.click(revoke);
    expect(onConfirm).toHaveBeenCalledWith(phone.id);
    expect(onRevoke).toHaveBeenCalledWith(phone.id);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("ApprovalBanner shows verification code and uses accent primary action", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    const onDeny = vi.fn();
    render(
      <ApprovalBanner
        request={approvalRequest}
        now={NOW}
        pending={false}
        onApprove={onApprove}
        onDeny={onDeny}
      />,
    );

    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("iPad Air requests access");
    expect(banner).toHaveTextContent("Check the code on the tablet: K7QM-2XFD");
    expect(banner).toHaveTextContent("expires in 9 min");
    const deny = screen.getByRole("button", { name: "Deny" });
    const approve = screen.getByRole("button", { name: "Approve" });
    expect(deny).toHaveAttribute("data-variant", "secondary");
    expect(approve).toHaveAttribute("data-variant", "primary");

    await user.click(deny);
    await user.click(approve);
    expect(onDeny).toHaveBeenCalledWith(approvalRequest.deviceId);
    expect(onApprove).toHaveBeenCalledWith(approvalRequest.deviceId);
  });

  test("a device's second line leads with its state, then how it was added", () => {
    expect(deviceLine(phone, NOW)).toBe("Online · signed in just now");
    expect(deviceLine(browserDevice, NOW)).toBe("Last seen 3 days ago · signed in Dec 6");
    expect(
      deviceLine(
        {
          ...browserDevice,
          addedVia: "ticket",
          addedAt: Date.UTC(2026, 10, 2, 12),
          lastActiveAt: NOW - 5 * 60_000,
        },
        NOW,
      ),
    ).toBe("Last seen 5 min ago · added with a QR code Nov 2");
    expect(deviceLine({ ...browserDevice, lastActiveAt: null, addedAt: null }, NOW)).toBe(
      "Never active · signed in",
    );
  });

  test("DeviceList confirms Revoke in an alert dialog and keeps current browser non-revocable", async () => {
    const user = userEvent.setup();
    const onRevoke = vi.fn();
    const devices: TrustedDevices = {
      currentDeviceId: browserDevice.id,
      policy: "trust",
      devices: [phone, browserDevice],
      approvals: [],
    };
    render(
      <DeviceList devices={devices} now={NOW} pending={false} failed={false} onRevoke={onRevoke} />,
    );

    const list = screen.getByRole("list", { name: "Devices" });
    const phoneRow = screen.getByRole("listitem", { name: "Pixel 8" });
    expect(list.contains(phoneRow)).toBe(true);
    // State leads the second line; one quiet action, no status column.
    expect(phoneRow).toHaveTextContent("Pixel 8Online · signed in just now");
    const revoke = within(phoneRow).getByRole("button", { name: "Revoke Pixel 8" });
    expect(revoke).toHaveTextContent("Revoke…");
    expect(revoke).toHaveAttribute("data-variant", "ghost");
    expect(revoke).toHaveAttribute("aria-haspopup", "dialog");

    // Cancel keeps the device.
    await user.click(revoke);
    const cancelled = screen.getByRole("alertdialog", { name: "Revoke Pixel 8?" });
    await user.click(within(cancelled).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onRevoke).not.toHaveBeenCalled();

    // The destructive confirm revokes.
    await user.click(revoke);
    const dialog = screen.getByRole("alertdialog", { name: "Revoke Pixel 8?" });
    const confirm = within(dialog).getByRole("button", { name: "Revoke device" });
    expect(confirm).toHaveAttribute("data-variant", "destructive");
    await user.click(confirm);
    expect(onRevoke).toHaveBeenCalledWith(phone.id);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    const selfRow = screen.getByRole("listitem", { name: "Chrome" });
    expect(selfRow).toHaveTextContent("This browser");
    expect(selfRow.querySelector("button")).toBeNull();
  });

  test("ApprovalPolicySwitch toggles between trust and approve", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ApprovalPolicySwitch policy="trust" pending={false} failed={false} onChange={onChange} />,
    );

    const toggle = screen.getByRole("switch", { name: "Ask before a new device connects" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveAccessibleDescription(
      "Off: any device signed in to your account connects right away",
    );
    await user.click(toggle);
    expect(onChange).toHaveBeenCalledWith("approve");
  });

  test("RevokedDevices renders restore action as secondary capsule", async () => {
    const user = userEvent.setup();
    const onRestore = vi.fn();
    render(
      <RevokedDevices
        devices={[{ id: "abcdef1234567890", revokedAt: NOW }]}
        pending={false}
        onRestore={onRestore}
      />,
    );

    const restore = screen.getByRole("button", { name: "Restore" });
    expect(restore).toHaveAttribute("data-variant", "secondary");
    await user.click(restore);
    expect(onRestore).toHaveBeenCalledWith("abcdef1234567890");
  });
});
