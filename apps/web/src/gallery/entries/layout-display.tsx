import { InfoIcon, PlusIcon, TerminalIcon, TriangleAlertIcon } from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Alert,
  AlertDescription,
  AlertTitle,
  AspectRatio,
  AutoHeight,
  Badge,
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  DirectionProvider,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollArea,
  ScrollBar,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_TERMINALS } from "../fixtures.ts";
import { GalleryBox, GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;

function AccordionGallery() {
  return (
    <GalleryState title="One open, one collapsed, one disabled">
      <GalleryBox wide>
        <Accordion type="single" defaultValue="a" collapsible>
          <AccordionItem value="a">
            <AccordionTrigger>What is a Space?</AccordionTrigger>
            <AccordionContent>
              A group of related terminals, usually tied to one repository.
            </AccordionContent>
          </AccordionItem>
          <AccordionItem value="b">
            <AccordionTrigger>How do I add a phone?</AccordionTrigger>
            <AccordionContent>Scan the QR code in Settings.</AccordionContent>
          </AccordionItem>
          <AccordionItem value="c" disabled>
            <AccordionTrigger>Unavailable</AccordionTrigger>
            <AccordionContent>Disabled item.</AccordionContent>
          </AccordionItem>
        </Accordion>
      </GalleryBox>
    </GalleryState>
  );
}

function AlertGallery() {
  return (
    <>
      <GalleryState title="default and destructive">
        <GalleryBox wide>
          <Alert>
            <InfoIcon aria-hidden="true" />
            <AlertTitle>Computer connected</AlertTitle>
            <AlertDescription>You can view terminals from this device.</AlertDescription>
          </Alert>
        </GalleryBox>
        <GalleryBox wide>
          <Alert variant="destructive" onDismiss={noop} dismissLabel="Dismiss alert">
            <TriangleAlertIcon aria-hidden="true" />
            <AlertTitle>Connection interrupted</AlertTitle>
            <AlertDescription>Relay is temporarily unreachable. Retrying.</AlertDescription>
          </Alert>
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Banner">
        <GalleryBox wide>
          <Alert variant="banner">
            <AlertDescription>
              A new version is available and applies after restart.
            </AlertDescription>
          </Alert>
        </GalleryBox>
        <GalleryBox wide>
          <Alert variant="destructive-banner">
            <AlertDescription>This computer is offline.</AlertDescription>
          </Alert>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function AspectRatioGallery() {
  return (
    <GalleryState title="16:9 and 1:1">
      <div className="w-64">
        <AspectRatio ratio={16 / 9} className="rounded-card bg-fill-regular" />
      </div>
      <div className="w-32">
        <AspectRatio ratio={1} className="rounded-card bg-fill-strong" />
      </div>
    </GalleryState>
  );
}

function AutoHeightGallery() {
  return (
    <GalleryState title="Wraps multiline content">
      <GalleryBox>
        <AutoHeight className="rounded-card border border-line">
          <p className="m-0">First line of text</p>
          <p className="m-0">Second line of text</p>
        </AutoHeight>
      </GalleryBox>
    </GalleryState>
  );
}

function BreadcrumbGallery() {
  return (
    <GalleryState title="Link, ellipsis, current page">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="#home">Home</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbEllipsis />
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>Account and devices</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    </GalleryState>
  );
}

function CardGallery() {
  return (
    <GalleryState title="Complete card">
      <GalleryBox>
        <Card>
          <CardHeader>
            <CardTitle>MacBook Pro</CardTitle>
            <CardDescription>4 terminals · Online</CardDescription>
            <CardAction>
              <Badge color="green">Online</Badge>
            </CardAction>
          </CardHeader>
          <CardContent>Recent activity: claude · sigo needs you.</CardContent>
          <CardFooter>
            <Button variant="outline">Open</Button>
          </CardFooter>
        </Card>
      </GalleryBox>
    </GalleryState>
  );
}

function CarouselGallery() {
  return (
    <GalleryState title="Three slides, starting on first">
      <div className="w-80 px-12">
        <Carousel>
          <CarouselContent>
            {["Slide 1", "Slide 2", "Slide 3"].map((label) => (
              <CarouselItem key={label}>
                <div className="grid h-32 place-items-center rounded-card bg-fill-regular">
                  {label}
                </div>
              </CarouselItem>
            ))}
          </CarouselContent>
          <CarouselPrevious />
          <CarouselNext />
        </Carousel>
      </div>
    </GalleryState>
  );
}

function CollapsibleGallery() {
  return (
    <>
      {[true, false].map((open) => (
        <GalleryState key={String(open)} title={open ? "Expanded" : "Collapsed"}>
          <GalleryBox>
            <Collapsible defaultOpen={open}>
              <CollapsibleTrigger asChild>
                <Button variant="ghost">Done (2)</Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <p className="m-0">zsh · herdr</p>
                <p className="m-0">opencode · docs</p>
              </CollapsibleContent>
            </Collapsible>
          </GalleryBox>
        </GalleryState>
      ))}
    </>
  );
}

function CommandGallery() {
  return (
    <>
      <GalleryState title="Inline list">
        <GalleryBox>
          <Command className="rounded-card border border-line">
            <CommandInput placeholder="Search terminals" />
            <CommandList>
              <CommandEmpty>No matching terminals</CommandEmpty>
              <CommandGroup heading="Terminals">
                {GALLERY_TERMINALS.map((terminal) => (
                  <CommandItem key={terminal.id}>
                    <TerminalIcon aria-hidden="true" />
                    {terminal.name}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
              <CommandGroup heading="Actions">
                <CommandItem>
                  <PlusIcon aria-hidden="true" />
                  New terminal
                  <CommandShortcut>⌘T</CommandShortcut>
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </GalleryBox>
      </GalleryState>
      <GalleryState title="No results">
        <GalleryBox>
          <Command className="rounded-card border border-line">
            <CommandInput placeholder="Search terminals" value="nonexistent" />
            <CommandList>
              <CommandEmpty>No matching terminals</CommandEmpty>
            </CommandList>
          </Command>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function DirectionGallery() {
  return (
    <>
      {(["ltr", "rtl"] as const).map((dir) => (
        <GalleryState key={dir} title={dir}>
          <DirectionProvider dir={dir}>
            <div dir={dir} className="w-80">
              <Tabs defaultValue="a">
                <TabsList>
                  <TabsTrigger value="a">First</TabsTrigger>
                  <TabsTrigger value="b">Second</TabsTrigger>
                </TabsList>
                <TabsContent value="a">First tab content</TabsContent>
              </Tabs>
            </div>
          </DirectionProvider>
        </GalleryState>
      ))}
    </>
  );
}

function ResizableGallery() {
  return (
    <GalleryState title="Two-panel horizontal split">
      <div className="h-32 w-96 rounded-card border border-line">
        <ResizablePanelGroup orientation="horizontal">
          <ResizablePanel defaultSize={40} className="p-3 text-body-sm">
            Left
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize={60} className="p-3 text-body-sm">
            Right
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </GalleryState>
  );
}

function ScrollAreaGallery() {
  return (
    <GalleryState title="Vertical scroll area">
      <ScrollArea className="h-32 w-64 rounded-card border border-line p-3">
        <div className="flex flex-col gap-1 text-body-sm">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i}>Row {i + 1}</div>
          ))}
        </div>
        <ScrollBar orientation="vertical" />
      </ScrollArea>
    </GalleryState>
  );
}

export const layoutDisplayEntries = {
  accordion: {
    covers: [Accordion, AccordionContent, AccordionItem, AccordionTrigger],
    render: AccordionGallery,
  },
  alert: { covers: [Alert, AlertDescription, AlertTitle], render: AlertGallery },
  "aspect-ratio": { covers: [AspectRatio], render: AspectRatioGallery },
  "auto-height": { covers: [AutoHeight], render: AutoHeightGallery },
  breadcrumb: {
    covers: [
      Breadcrumb,
      BreadcrumbEllipsis,
      BreadcrumbItem,
      BreadcrumbLink,
      BreadcrumbList,
      BreadcrumbPage,
      BreadcrumbSeparator,
    ],
    render: BreadcrumbGallery,
  },
  card: {
    covers: [Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle],
    render: CardGallery,
  },
  carousel: {
    covers: [Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious],
    render: CarouselGallery,
  },
  collapsible: {
    covers: [Collapsible, CollapsibleContent, CollapsibleTrigger],
    render: CollapsibleGallery,
  },
  command: {
    covers: [
      Command,
      CommandEmpty,
      CommandGroup,
      CommandInput,
      CommandItem,
      CommandList,
      CommandSeparator,
      CommandShortcut,
    ],
    render: CommandGallery,
  },
  direction: { covers: [DirectionProvider], render: DirectionGallery },
  resizable: {
    covers: [ResizableHandle, ResizablePanel, ResizablePanelGroup],
    render: ResizableGallery,
  },
  "scroll-area": { covers: [ScrollArea, ScrollBar], render: ScrollAreaGallery },
} satisfies GalleryGroup;
