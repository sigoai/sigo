import { useEffect, useState } from "react";

import {
  Button,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  NoticeButton,
  NoticeCard,
  Popover,
  PopoverAnchor,
  PopoverArrow,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  PortalContainerProvider,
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

function NoticeGallery() {
  return (
    <>
      <GalleryState title="one line / with a key / without a way back">
        <div className="flex flex-col items-start gap-3">
          <NoticeCard text="Closed vim" onClose={() => undefined}>
            <NoticeButton>Undo</NoticeButton>
          </NoticeCard>
          <NoticeCard text="PAY-38 moved to Accepted" onClose={() => undefined}>
            <NoticeButton keys={"\u2318Z"}>Undo</NoticeButton>
          </NoticeCard>
          <NoticeCard text="You left the terminal. Press Return to type in it again." />
        </div>
      </GalleryState>
      <GalleryState title="with a line that explains it">
        <NoticeCard
          text="Staging is deleted"
          detail="Its 4 Tasks are in In review now"
          onClose={() => undefined}
        >
          <NoticeButton keys={"\u2318Z"}>Undo</NoticeButton>
        </NoticeCard>
      </GalleryState>
    </>
  );
}

export const overlayFloatingEntries = {
  "hover-card": {
    covers: [HoverCard, HoverCardContent, HoverCardTrigger],
    render: HoverCardGallery,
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
  notice: { covers: [NoticeButton, NoticeCard], render: NoticeGallery },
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
