import { TrashIcon } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerOverlay,
  DrawerPortal,
  DrawerTitle,
  DrawerTrigger,
  FlatAlertDialogContent,
  FlatDialogContent,
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

function AlertDialogGallery() {
  return (
    <GalleryState title="Open: with icon">
      <AlertDialog open>
        <AlertDialogTrigger asChild>
          <Button variant="destructive">End terminal</Button>
        </AlertDialogTrigger>
        <AlertDialogPortal>
          <AlertDialogOverlay />
        </AlertDialogPortal>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia>
              <TrashIcon aria-hidden="true" />
            </AlertDialogMedia>
            <AlertDialogTitle>End this terminal?</AlertDialogTitle>
            <AlertDialogDescription>
              The program running in this terminal will be terminated.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive">End</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </GalleryState>
  );
}

function FlatAlertDialogGallery() {
  return (
    <GalleryState title="Open: small">
      <AlertDialog open>
        <FlatAlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out of this computer?</AlertDialogTitle>
            <AlertDialogDescription>
              You will need to confirm this device again when reconnecting.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction>Sign out</AlertDialogAction>
          </AlertDialogFooter>
        </FlatAlertDialogContent>
      </AlertDialog>
    </GalleryState>
  );
}

function DialogGallery() {
  return (
    <GalleryState title="Open: title, body, footer">
      <Dialog open>
        <DialogTrigger asChild>
          <Button>Rename</Button>
        </DialogTrigger>
        <DialogPortal>
          <DialogOverlay />
        </DialogPortal>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename terminal</DialogTitle>
            <DialogDescription>The new name syncs to all devices.</DialogDescription>
          </DialogHeader>
          <p>Current name: claude · sigo</p>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <Button variant="primary">Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </GalleryState>
  );
}

function FlatDialogGallery() {
  return (
    <GalleryState title="Open: small">
      <Dialog open>
        <FlatDialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Add phone</DialogTitle>
            <DialogDescription>
              Scan with your phone to sign into the same account.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter showCloseButton />
        </FlatDialogContent>
      </Dialog>
    </GalleryState>
  );
}

function CommandDialogGallery() {
  return (
    <GalleryState title="Open">
      <CommandDialog open title="Command palette" description="Search commands">
        <CommandInput placeholder="Type a command" />
        <CommandList>
          <CommandEmpty>No matching commands</CommandEmpty>
          <CommandGroup heading="Terminals">
            <CommandItem>
              New terminal
              <CommandShortcut>⌘T</CommandShortcut>
            </CommandItem>
            <CommandItem>Close pane (keep running)</CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </GalleryState>
  );
}

function DrawerGallery() {
  return (
    <GalleryState title="Open">
      <Drawer open>
        <DrawerTrigger asChild>
          <Button>Open drawer</Button>
        </DrawerTrigger>
        <DrawerPortal>
          <DrawerOverlay />
        </DrawerPortal>
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>Quick reply</DrawerTitle>
            <DrawerDescription>Choose a reply to send to the agent.</DrawerDescription>
          </DrawerHeader>
          <DrawerFooter>
            <Button variant="primary">Send</Button>
            <DrawerClose asChild>
              <Button variant="outline">Cancel</Button>
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </GalleryState>
  );
}

function SheetGallery() {
  return (
    <GalleryState title="Open: right side">
      <Sheet open>
        <SheetTrigger asChild>
          <Button>Open sheet</Button>
        </SheetTrigger>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Terminal details</SheetTitle>
            <SheetDescription>claude · sigo</SheetDescription>
          </SheetHeader>
          <SheetBody>
            <p>Running on MacBook Pro, needs you.</p>
          </SheetBody>
          <SheetFooter>
            <SheetClose asChild>
              <Button variant="outline">Close</Button>
            </SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </GalleryState>
  );
}

export const overlayDialogEntries = {
  "alert-dialog": {
    covers: [
      AlertDialog,
      AlertDialogAction,
      AlertDialogCancel,
      AlertDialogContent,
      AlertDialogDescription,
      AlertDialogFooter,
      AlertDialogHeader,
      AlertDialogMedia,
      AlertDialogOverlay,
      AlertDialogPortal,
      AlertDialogTitle,
      AlertDialogTrigger,
    ],
    render: AlertDialogGallery,
  },
  "command-dialog": {
    covers: [
      CommandDialog,
      CommandEmpty,
      CommandGroup,
      CommandInput,
      CommandItem,
      CommandList,
      CommandShortcut,
    ],
    render: CommandDialogGallery,
  },
  dialog: {
    covers: [
      Dialog,
      DialogClose,
      DialogContent,
      DialogDescription,
      DialogFooter,
      DialogHeader,
      DialogOverlay,
      DialogPortal,
      DialogTitle,
      DialogTrigger,
    ],
    render: DialogGallery,
  },
  drawer: {
    covers: [
      Drawer,
      DrawerClose,
      DrawerContent,
      DrawerDescription,
      DrawerFooter,
      DrawerHeader,
      DrawerOverlay,
      DrawerPortal,
      DrawerTitle,
      DrawerTrigger,
    ],
    render: DrawerGallery,
  },
  "flat-alert-dialog": { covers: [FlatAlertDialogContent], render: FlatAlertDialogGallery },
  "flat-dialog": { covers: [FlatDialogContent], render: FlatDialogGallery },
  sheet: {
    covers: [
      Sheet,
      SheetBody,
      SheetClose,
      SheetContent,
      SheetDescription,
      SheetFooter,
      SheetHeader,
      SheetTitle,
      SheetTrigger,
    ],
    render: SheetGallery,
  },
} satisfies GalleryGroup;
