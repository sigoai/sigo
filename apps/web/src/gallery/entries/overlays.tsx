import { TrashIcon } from "lucide-react";
import { useEffect, useState } from "react";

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
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuPortal,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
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
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  FlatAlertDialogContent,
  FlatDialogContent,
  FlatDropdownMenuContent,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarGroup,
  MenubarItem,
  MenubarLabel,
  MenubarMenu,
  MenubarPortal,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuIndicator,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
  NavigationMenuViewport,
  navigationMenuTriggerStyle,
  Popover,
  PopoverAnchor,
  PopoverArrow,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  PortalContainerProvider,
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  toast,
  Toaster,
  Tooltip,
  TooltipContent,
  TooltipDescription,
  TooltipProvider,
  TooltipTitle,
  TooltipTrigger,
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
            <Button variant="accent">Save</Button>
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
            <Button variant="accent">Send</Button>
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

function DropdownMenuGallery() {
  return (
    <GalleryState title="Open: groups, checkbox, radio, submenu">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">Pane menu</Button>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>Pane</DropdownMenuLabel>
            <DropdownMenuGroup>
              <DropdownMenuItem>
                Split right
                <DropdownMenuShortcut>⌘D</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem disabled>Split down</DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked>Show header</DropdownMenuCheckboxItem>
            <DropdownMenuRadioGroup value="13">
              <DropdownMenuRadioItem value="13">Font size 13</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="15">Font size 15</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuSub open>
              <DropdownMenuSubTrigger>Move to Space</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem>Sigo</DropdownMenuItem>
                <DropdownMenuItem>Relay</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem variant="destructive">End terminal</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </GalleryState>
  );
}

function FlatDropdownMenuGallery() {
  return (
    <GalleryState title="Open">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">Flat menu</Button>
        </DropdownMenuTrigger>
        <FlatDropdownMenuContent align="start">
          <DropdownMenuLabel>Sort</DropdownMenuLabel>
          <DropdownMenuItem>By name</DropdownMenuItem>
          <DropdownMenuItem>By time</DropdownMenuItem>
        </FlatDropdownMenuContent>
      </DropdownMenu>
    </GalleryState>
  );
}

function ContextMenuGallery() {
  return (
    <GalleryState title="Right-click to open">
      <ContextMenu modal={false}>
        <ContextMenuTrigger asChild>
          <div
            data-gallery-trigger
            className="grid h-24 w-60 place-items-center rounded-card border border-dashed border-line text-fg-muted"
          >
            Right-click here
          </div>
        </ContextMenuTrigger>
        <ContextMenuPortal>
          <ContextMenuContent>
            <ContextMenuLabel>Terminal</ContextMenuLabel>
            <ContextMenuGroup>
              <ContextMenuItem>
                Copy
                <ContextMenuShortcut>⌘C</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem disabled>Paste</ContextMenuItem>
            </ContextMenuGroup>
            <ContextMenuSeparator />
            <ContextMenuCheckboxItem checked>Follow output</ContextMenuCheckboxItem>
            <ContextMenuRadioGroup value="theme">
              <ContextMenuRadioItem value="theme">Follow theme</ContextMenuRadioItem>
              <ContextMenuRadioItem value="dark">Always dark</ContextMenuRadioItem>
            </ContextMenuRadioGroup>
            <ContextMenuSeparator />
            <ContextMenuSub>
              <ContextMenuSubTrigger>More</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <ContextMenuItem>Clear screen</ContextMenuItem>
              </ContextMenuSubContent>
            </ContextMenuSub>
          </ContextMenuContent>
        </ContextMenuPortal>
      </ContextMenu>
    </GalleryState>
  );
}

function PopoverGallery() {
  return (
    <GalleryState title="Open: title, description, arrow">
      <Popover open>
        <PopoverAnchor asChild>
          <span className="inline-block">
            <PopoverTrigger asChild>
              <Button variant="outline">Filter</Button>
            </PopoverTrigger>
          </span>
        </PopoverAnchor>
        <PopoverContent align="start">
          <PopoverHeader>
            <PopoverTitle>Filter computers</PopoverTitle>
            <PopoverDescription>Show online computers only.</PopoverDescription>
          </PopoverHeader>
          <PopoverArrow />
        </PopoverContent>
      </Popover>
    </GalleryState>
  );
}

function PortalContainerGallery() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return (
    <GalleryState title="Mount overlay into a specific container">
      <div ref={setContainer} className="relative h-48 w-96 rounded-card border border-line p-3">
        <PortalContainerProvider container={container}>
          {container && (
            <Popover open>
              <PopoverTrigger asChild>
                <Button variant="outline">Overlay inside container</Button>
              </PopoverTrigger>
              <PopoverContent align="start">Mounted inside the box</PopoverContent>
            </Popover>
          )}
        </PortalContainerProvider>
      </div>
    </GalleryState>
  );
}

function HoverCardGallery() {
  return (
    <GalleryState title="Open">
      <HoverCard open>
        <HoverCardTrigger asChild>
          <Button variant="link">MacBook Pro</Button>
        </HoverCardTrigger>
        <HoverCardContent align="start">
          <p className="m-0">Online · 4 terminals, 1 needs you.</p>
        </HoverCardContent>
      </HoverCard>
    </GalleryState>
  );
}

function TooltipGallery() {
  return (
    <TooltipProvider>
      <GalleryState title="Default color">
        <Tooltip open>
          <TooltipTrigger asChild>
            <Button variant="outline">New terminal</Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <TooltipTitle>New terminal</TooltipTitle>
            <TooltipDescription>Open in the current Space</TooltipDescription>
          </TooltipContent>
        </Tooltip>
      </GalleryState>
      <div className="h-16" />
      <GalleryState title="Inverted">
        <Tooltip open>
          <TooltipTrigger asChild>
            <Button variant="outline">Split</Button>
          </TooltipTrigger>
          <TooltipContent side="right" color="inverted">
            ⌘D
          </TooltipContent>
        </Tooltip>
      </GalleryState>
    </TooltipProvider>
  );
}

function ToasterGallery() {
  useEffect(() => {
    toast.success("Appearance saved", { id: "success" });
    toast.error("Could not connect to relay", {
      id: "error",
      description: "Check your network and try again.",
    });
    toast.warning("Computer offline", { id: "warning" });
    toast("New device connected", {
      id: "action",
      action: { label: "View", onClick: () => undefined },
      cancel: { label: "Dismiss", onClick: () => undefined },
    });
  }, []);
  return (
    <GalleryState title="success / error / warning / with actions">
      <Toaster duration={Number.POSITIVE_INFINITY} visibleToasts={4} />
    </GalleryState>
  );
}

function MenubarGallery() {
  return (
    <GalleryState title="Open: File menu">
      <Menubar defaultValue="file">
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarPortal>
            <MenubarContent>
              <MenubarLabel>Terminal</MenubarLabel>
              <MenubarGroup>
                <MenubarItem>
                  New
                  <MenubarShortcut>⌘T</MenubarShortcut>
                </MenubarItem>
                <MenubarItem disabled>Save as</MenubarItem>
              </MenubarGroup>
              <MenubarSeparator />
              <MenubarCheckboxItem checked>Auto-save</MenubarCheckboxItem>
              <MenubarRadioGroup value="a">
                <MenubarRadioItem value="a">Comfortable</MenubarRadioItem>
                <MenubarRadioItem value="b">Compact</MenubarRadioItem>
              </MenubarRadioGroup>
              <MenubarSeparator />
              <MenubarSub>
                <MenubarSubTrigger>Open recent</MenubarSubTrigger>
                <MenubarSubContent>
                  <MenubarItem>claude · sigo</MenubarItem>
                </MenubarSubContent>
              </MenubarSub>
            </MenubarContent>
          </MenubarPortal>
        </MenubarMenu>
        <MenubarMenu value="view">
          <MenubarTrigger>View</MenubarTrigger>
          <MenubarContent>
            <MenubarItem>Zoom</MenubarItem>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>
    </GalleryState>
  );
}

function NavigationMenuGallery() {
  return (
    <GalleryState title="Open: Product">
      <NavigationMenu defaultValue="product">
        <NavigationMenuList>
          <NavigationMenuItem value="product">
            <NavigationMenuTrigger>Product</NavigationMenuTrigger>
            <NavigationMenuContent>
              <ul className="m-0 grid w-60 list-none gap-1 p-0">
                <li>
                  <NavigationMenuLink href="#desktop">Desktop workbench</NavigationMenuLink>
                </li>
                <li>
                  <NavigationMenuLink href="#mobile">Mobile</NavigationMenuLink>
                </li>
              </ul>
            </NavigationMenuContent>
          </NavigationMenuItem>
          <NavigationMenuItem value="docs">
            <NavigationMenuLink href="#docs" className={navigationMenuTriggerStyle()}>
              Docs
            </NavigationMenuLink>
          </NavigationMenuItem>
          <NavigationMenuIndicator />
        </NavigationMenuList>
      </NavigationMenu>
    </GalleryState>
  );
}

export const overlayEntries = {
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
  "context-menu": {
    covers: [
      ContextMenu,
      ContextMenuCheckboxItem,
      ContextMenuContent,
      ContextMenuGroup,
      ContextMenuItem,
      ContextMenuLabel,
      ContextMenuPortal,
      ContextMenuRadioGroup,
      ContextMenuRadioItem,
      ContextMenuSeparator,
      ContextMenuShortcut,
      ContextMenuSub,
      ContextMenuSubContent,
      ContextMenuSubTrigger,
      ContextMenuTrigger,
    ],
    render: ContextMenuGallery,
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
  "dropdown-menu": {
    covers: [
      DropdownMenu,
      DropdownMenuCheckboxItem,
      DropdownMenuContent,
      DropdownMenuGroup,
      DropdownMenuItem,
      DropdownMenuLabel,
      DropdownMenuPortal,
      DropdownMenuRadioGroup,
      DropdownMenuRadioItem,
      DropdownMenuSeparator,
      DropdownMenuShortcut,
      DropdownMenuSub,
      DropdownMenuSubContent,
      DropdownMenuSubTrigger,
      DropdownMenuTrigger,
    ],
    render: DropdownMenuGallery,
  },
  "flat-alert-dialog": { covers: [FlatAlertDialogContent], render: FlatAlertDialogGallery },
  "flat-dialog": { covers: [FlatDialogContent], render: FlatDialogGallery },
  "flat-dropdown-menu": { covers: [FlatDropdownMenuContent], render: FlatDropdownMenuGallery },
  "hover-card": {
    covers: [HoverCard, HoverCardContent, HoverCardTrigger],
    render: HoverCardGallery,
  },
  menubar: {
    covers: [
      Menubar,
      MenubarCheckboxItem,
      MenubarContent,
      MenubarGroup,
      MenubarItem,
      MenubarLabel,
      MenubarMenu,
      MenubarPortal,
      MenubarRadioGroup,
      MenubarRadioItem,
      MenubarSeparator,
      MenubarShortcut,
      MenubarSub,
      MenubarSubContent,
      MenubarSubTrigger,
      MenubarTrigger,
    ],
    render: MenubarGallery,
  },
  "navigation-menu": {
    covers: [
      NavigationMenu,
      NavigationMenuContent,
      NavigationMenuIndicator,
      NavigationMenuItem,
      NavigationMenuLink,
      NavigationMenuList,
      NavigationMenuTrigger,
      NavigationMenuViewport,
    ],
    render: NavigationMenuGallery,
  },
  popover: {
    covers: [
      Popover,
      PopoverAnchor,
      PopoverArrow,
      PopoverContent,
      PopoverDescription,
      PopoverHeader,
      PopoverTitle,
      PopoverTrigger,
    ],
    render: PopoverGallery,
  },
  "portal-container": { covers: [PortalContainerProvider], render: PortalContainerGallery },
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
  toaster: { covers: [Toaster], render: ToasterGallery },
  tooltip: {
    covers: [
      Tooltip,
      TooltipContent,
      TooltipDescription,
      TooltipProvider,
      TooltipTitle,
      TooltipTrigger,
    ],
    render: TooltipGallery,
  },
} satisfies GalleryGroup;
