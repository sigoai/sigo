import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  COMPACT_CONFIRM_CLASS,
} from "../../ui/index.ts";

/**
 * "Revoke {device}?" (DeskDevices removal=revokeDevice, decision 0143): the ordinary Revoke confirms because the device
 * loses access at once. "Not me, revoke" on a new-device notice does not: the owner decided that urgent path stays one
 * click, and Restore under Revoked brings the device back.
 */
export function RevokeDeviceDialog({
  name,
  onRevoke,
  onCancel,
}: {
  name: string;
  onRevoke: () => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent className={COMPACT_CONFIRM_CLASS.content}>
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
            Revoke {name}?
          </AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            It disconnects now. To restore access on this computer, find it with sigo device list
            and use {"sigo device restore <device>"}. New devices will wait for your approval. The
            device stays signed in to your account.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <AlertDialogCancel size="small" className="font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            size="small"
            className="font-semibold"
            onClick={onRevoke}
          >
            Revoke device
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
