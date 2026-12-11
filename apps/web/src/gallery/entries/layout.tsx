import type { BotDecisionCardView } from "@sigo/bots/contract";
import { InfoIcon, MonitorIcon, PlusIcon, TerminalIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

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
  Avatar,
  AvatarFallback,
  Badge,
  BotAvatar,
  BotDecisionCard,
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
  ChatThread,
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
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FlatTabsList,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  PaginationRoot,
  AgentMark,
  PaneCard,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollArea,
  ScrollBar,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuLines,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  InitialTile,
  SplitSidebar,
  StatusDot,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type PaneCardView,
  type RequestOption,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  GALLERY_CHAT_COMPOSER,
  GALLERY_CHAT_ENTRIES,
  GALLERY_REQUEST,
  GALLERY_REQUEST_OPTIONS,
  GALLERY_SPACES,
  GALLERY_TERMINALS,
} from "../fixtures.ts";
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

function EmptyGallery() {
  return (
    <GalleryState title="Icon, title, description, action">
      <GalleryBox wide>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MonitorIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No computers yet</EmptyTitle>
            <EmptyDescription>
              Run sigo login on a computer to link it to your account.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="accent">View steps</Button>
          </EmptyContent>
        </Empty>
      </GalleryBox>
    </GalleryState>
  );
}

function ItemGallery() {
  return (
    <>
      {(["default", "outline", "muted"] as const).map((variant) => (
        <GalleryState key={variant} title={`Variant ${variant}`}>
          <GalleryBox wide>
            <Item variant={variant}>
              <ItemMedia variant="icon">
                <MonitorIcon aria-hidden="true" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>MacBook Pro</ItemTitle>
                <ItemDescription>4 terminals · Online</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button variant="outline" size="small">
                  Open
                </Button>
              </ItemActions>
            </Item>
          </GalleryBox>
        </GalleryState>
      ))}
      <GalleryState title="Group, header/footer, small">
        <GalleryBox wide>
          <ItemGroup>
            <Item size="sm" variant="outline" role="listitem">
              <ItemHeader>Phone</ItemHeader>
              <ItemContent>
                <ItemTitle>iPhone</ItemTitle>
              </ItemContent>
              <ItemFooter>3 min ago</ItemFooter>
            </Item>
          </ItemGroup>
          <ItemSeparator />
          <ItemGroup>
            <Item size="sm" variant="outline" role="listitem">
              <ItemContent>
                <ItemTitle>iPad</ItemTitle>
              </ItemContent>
            </Item>
          </ItemGroup>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function PaginationGallery() {
  const [page, setPage] = useState(5);
  return (
    <>
      <GalleryState title="Composed">
        <Pagination total={12} current={page} onPageChange={setPage} />
      </GalleryState>
      <GalleryState title="Primitives">
        <PaginationRoot>
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious href="#prev" />
            </PaginationItem>
            <PaginationItem>
              <PaginationLink href="#1">1</PaginationLink>
            </PaginationItem>
            <PaginationItem>
              <PaginationLink href="#2" isActive>
                2
              </PaginationLink>
            </PaginationItem>
            <PaginationItem>
              <PaginationEllipsis />
            </PaginationItem>
            <PaginationItem>
              <PaginationNext href="#next" />
            </PaginationItem>
          </PaginationContent>
        </PaginationRoot>
      </GalleryState>
    </>
  );
}

const PANE_CARD_STATES = ["attention", "active", "idle", "exited"] as const;

function PaneCardGallery() {
  return (
    <>
      {PANE_CARD_STATES.map((status) => (
        <GalleryState key={status} title={`status=${status}`}>
          <div className="flex gap-1.5 bg-surface-ground p-1.5">
            {[true, false].map((focused) => (
              <div key={String(focused)} className="flex h-36 w-80">
                <PaneCard
                  className="flex-1"
                  status={status}
                  focused={focused}
                  title={`${focused ? "SIGO-13" : "SIGO-22"} ${status}`}
                  agent="claude"
                  meta="claude · sigo-13 · feat/sigo-13"
                  view="terminal"
                  menu={
                    <Button size="small" variant="ghost" iconOnly aria-label="Pane menu">
                      <PlusIcon aria-hidden="true" />
                    </Button>
                  }
                >
                  <code>$ pnpm check</code>
                </PaneCard>
              </div>
            ))}
          </div>
        </GalleryState>
      ))}
      <GalleryState title="Offline">
        <div className="flex gap-1.5 bg-surface-ground p-1.5">
          <div className="flex h-36 w-80">
            <PaneCard
              className="flex-1"
              status="idle"
              focused={false}
              offline
              title="Tokyo deploy logs"
              meta="vps-tokyo"
            >
              <code>$ tail -f deploy.log</code>
            </PaneCard>
          </div>
        </div>
      </GalleryState>
      <GalleryState title="Agent marks" code="AgentMark">
        <div className="flex flex-wrap items-center gap-3 rounded-row bg-surface-ground px-3 py-2">
          {(
            [
              "claude",
              "codex",
              "agy",
              "opencode",
              "cursor",
              "copilot",
              "gemini",
              "kimi",
              "kiro",
              "amp",
              "pi",
              "crush",
              "agent",
            ] as const
          ).map((id) => (
            <AgentMark key={id} agent={id} />
          ))}
          <AgentMark agent={null} fallback="shell" />
          <AgentMark agent="claude" size="sm" />
        </div>
      </GalleryState>
    </>
  );
}

/** PaneCard chat view (SIGO-142): controlled `view` swaps body; request card replaces the waiting bar. */
function PaneCardChatDemo({
  initial,
  chatAvailable,
  options,
}: {
  initial: PaneCardView;
  chatAvailable: boolean;
  options?: readonly RequestOption[] | undefined;
}) {
  const [view, setView] = useState<PaneCardView>(initial);
  return (
    <div className="flex h-155 w-180 bg-surface-ground p-1.5">
      <PaneCard
        className="flex-1"
        status="attention"
        focused
        title="SIGO-13 wrap-up"
        agent="claude"
        meta="claude · sigo-13 · feat/sigo-13"
        view={view}
        chatAvailable={chatAvailable}
        onView={setView}
        chat={
          <ChatThread
            bare
            entries={GALLERY_CHAT_ENTRIES}
            request={{ ...GALLERY_REQUEST, options }}
            composer={GALLERY_CHAT_COMPOSER}
            onSend={noop}
            onKey={noop}
            onTerminal={() => setView("terminal")}
          />
        }
      >
        <code>$ claude</code>
      </PaneCard>
    </div>
  );
}

function PaneCardChatGallery() {
  return (
    <>
      <GalleryState
        title="Plain terminal: chat unavailable"
        code="view=terminal chatAvailable=false"
      >
        <PaneCardChatDemo initial="terminal" chatAvailable={false} />
      </GalleryState>
      <GalleryState
        title="Agent terminal: can switch to chat"
        code="view=terminal chatAvailable=true"
      >
        <PaneCardChatDemo initial="terminal" chatAvailable />
      </GalleryState>
      <GalleryState title="Chat view" code="view=chat requestMode=keys">
        <PaneCardChatDemo initial="chat" chatAvailable />
      </GalleryState>
      <GalleryState title="Chat view" code="view=chat requestMode=options">
        <PaneCardChatDemo initial="chat" chatAvailable options={GALLERY_REQUEST_OPTIONS} />
      </GalleryState>
    </>
  );
}

function ResizableGallery() {
  return (
    <GalleryState title="Horizontal and vertical">
      <div className="h-40 w-96 rounded-card border border-line">
        <ResizablePanelGroup orientation="horizontal">
          <ResizablePanel defaultSize="40%">
            <div className="p-3">Left</div>
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="60%">
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel defaultSize="50%">
                <div className="p-3">Top right</div>
              </ResizablePanel>
              <ResizableHandle />
              <ResizablePanel defaultSize="50%">
                <div className="p-3">Bottom right</div>
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </GalleryState>
  );
}

function ScrollAreaGallery() {
  return (
    <GalleryState title="Vertical and horizontal">
      <ScrollArea className="h-32 w-60 rounded-card border border-line">
        <div className="p-3">
          {Array.from({ length: 12 }, (_, index) => (
            <p key={index} className="m-0">{`Line ${index + 1}`}</p>
          ))}
        </div>
      </ScrollArea>
      <ScrollArea className="w-60 rounded-card border border-line whitespace-nowrap">
        <div className="flex gap-2 p-3">
          {GALLERY_TERMINALS.map((terminal) => (
            <Badge key={terminal.id}>{terminal.name}</Badge>
          ))}
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
    </GalleryState>
  );
}

function SidebarGallery() {
  return (
    <>
      <GalleryState title="Fixed sidebar + content area">
        <div className="h-96 w-full overflow-hidden rounded-card border border-line">
          <SidebarProvider className="min-h-0">
            <Sidebar collapsible="none">
              <SidebarHeader>
                <SidebarInput placeholder="Search" aria-label="Search terminals" />
              </SidebarHeader>
              <SidebarSeparator />
              <SidebarContent>
                <SidebarGroup>
                  <SidebarGroupLabel>Spaces</SidebarGroupLabel>
                  <SidebarGroupAction aria-label="New Space">
                    <PlusIcon aria-hidden="true" />
                  </SidebarGroupAction>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {GALLERY_SPACES.map((name, index) => (
                        <SidebarMenuItem key={name}>
                          <SidebarMenuButton isActive={index === 0}>
                            <InitialTile name={name} />
                            <span>{name}</span>
                          </SidebarMenuButton>
                          <SidebarMenuBadge>{index + 1}</SidebarMenuBadge>
                        </SidebarMenuItem>
                      ))}
                      <SidebarMenuItem>
                        <SidebarMenuButton>
                          <StatusDot status="attention" />
                          <span>claude · sigo</span>
                        </SidebarMenuButton>
                        <SidebarMenuAction aria-label="More">
                          <PlusIcon aria-hidden="true" />
                        </SidebarMenuAction>
                        <SidebarMenuSub>
                          <SidebarMenuSubItem>
                            <SidebarMenuSubButton href="#worktree" isActive>
                              worktree · main
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        </SidebarMenuSub>
                      </SidebarMenuItem>
                      <SidebarMenuItem>
                        <SidebarMenuSkeleton showIcon />
                      </SidebarMenuItem>
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              </SidebarContent>
              <SidebarFooter>
                <SidebarMenuButton>Settings</SidebarMenuButton>
              </SidebarFooter>
              <SidebarRail />
            </Sidebar>
            <SidebarInset className="p-3">
              <SidebarTrigger />
              <p>Content area</p>
            </SidebarInset>
          </SidebarProvider>
        </div>
      </GalleryState>
      <FloatingSidebarGallery />
    </>
  );
}

// Floating sidebar (decision 0055): translucent panel + two-line Bot rows.
const GALLERY_BOT_ROWS = [
  { name: "Iris", last: "#43 guardrail needs approval", time: "just now", waiting: 2 },
  { name: "Sentry On-call", last: "Investigating Sentry #88213", time: "2 min", waiting: 0 },
  { name: "PR Review", last: "MacBook offline · 2 queued", time: "1 hr", waiting: 0 },
] as const;

function FloatingSidebarGallery() {
  return (
    <GalleryState title="Floating panel + two-line rows" code='variant="floating" size="two-line"'>
      <div className="flex h-96 w-full overflow-hidden rounded-card bg-surface-ground p-2">
        <SidebarProvider className="h-full min-h-0">
          <Sidebar collapsible="none" variant="floating">
            <SidebarHeader>
              <SidebarInput placeholder="Search" aria-label="Search bots" />
            </SidebarHeader>
            <SidebarContent>
              <SidebarGroup>
                <SidebarGroupLabel>My bots</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {GALLERY_BOT_ROWS.map((bot, index) => (
                      <SidebarMenuItem key={bot.name}>
                        <SidebarMenuButton size="two-line" isActive={index === 0}>
                          <Avatar>
                            <AvatarFallback>{bot.name.slice(0, 1)}</AvatarFallback>
                          </Avatar>
                          <SidebarMenuLines
                            title={bot.name}
                            description={bot.last}
                            meta={bot.time}
                            badge={
                              bot.waiting > 0 ? (
                                <Badge color="orange">
                                  {bot.waiting}
                                  <span className="sr-only"> items need you</span>
                                </Badge>
                              ) : undefined
                            }
                          />
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </SidebarContent>
          </Sidebar>
          <SidebarInset className="bg-transparent p-3">
            <p>Content area</p>
          </SidebarInset>
        </SidebarProvider>
      </div>
    </GalleryState>
  );
}

function SplitSidebarGallery() {
  return (
    <GalleryState title="Top collapsed / expanded (Spaces above Inbox)">
      {[false, true].map((topOpen) => (
        <div key={String(topOpen)} className="flex h-80 w-64 rounded-card bg-surface-ground py-2">
          <SplitSidebar
            aria-label={topOpen ? "Sidebar (Spaces expanded)" : "Sidebar (Spaces collapsed)"}
            top={{
              title: "Spaces",
              defaultOpen: topOpen,
              content: GALLERY_SPACES.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="flex h-8.5 cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-2 text-left text-body-lg text-fg hover:bg-fill-hover"
                >
                  <InitialTile name={name} />
                  {name}
                </button>
              )),
            }}
            bottom={{
              title: "Inbox",
              adornment: <Badge size="sm">2</Badge>,
              content: GALLERY_TERMINALS.map((terminal) => {
                const head = terminal.name.split(" · ")[0];
                return (
                  <button
                    key={terminal.id}
                    type="button"
                    className="flex h-7.5 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-fg hover:bg-fill-hover"
                  >
                    <AgentMark agent={head === "zsh" ? null : head} />
                    <span className="min-w-0 flex-1 truncate">{terminal.name}</span>
                    <StatusDot status={terminal.status} />
                  </button>
                );
              }),
            }}
          />
        </div>
      ))}
    </GalleryState>
  );
}

const TAB_VARIANTS = ["default", "line", "big", "secondary", "third"] as const;

function TabsGallery() {
  return (
    <>
      {TAB_VARIANTS.map((variant) => (
        <GalleryState key={variant} title={`Variant ${variant}`}>
          <Tabs defaultValue="inbox">
            <TabsList variant={variant}>
              <TabsTrigger value="inbox">Inbox</TabsTrigger>
              <TabsTrigger value="spaces">Spaces</TabsTrigger>
              <TabsTrigger value="off" disabled>
                Disabled
              </TabsTrigger>
            </TabsList>
            <TabsContent value="inbox">2 items need you</TabsContent>
          </Tabs>
        </GalleryState>
      ))}
      <GalleryState title="Flat wrapper and small size" code="FlatTabsList">
        <Tabs defaultValue="a">
          <FlatTabsList>
            <TabsTrigger value="a">All</TabsTrigger>
            <TabsTrigger value="b">Mine</TabsTrigger>
          </FlatTabsList>
          <TabsContent value="a">All terminals</TabsContent>
        </Tabs>
        <Tabs defaultValue="a">
          <TabsList size="sm">
            <TabsTrigger value="a">Small</TabsTrigger>
            <TabsTrigger value="b">Tabs</TabsTrigger>
          </TabsList>
          <TabsContent value="a">Small content</TabsContent>
        </Tabs>
      </GalleryState>
    </>
  );
}

function BotAvatarGallery() {
  return (
    <>
      <GalleryState title="Sizes and muted state">
        <div className="flex items-center gap-3">
          <BotAvatar seed={1} tone={1} size="xs" />
          <BotAvatar seed={2} tone={2} size="sm" />
          <BotAvatar seed={3} tone={3} size="md" />
          <BotAvatar seed={4} tone={4} size="lg" />
          <BotAvatar seed={5} tone={5} size="md" muted />
        </div>
      </GalleryState>
      <GalleryState title="Five halftone accent tones">
        <div className="flex items-center gap-3">
          <BotAvatar seed={1} tone={1} size="sm" />
          <BotAvatar seed={2} tone={2} size="sm" />
          <BotAvatar seed={3} tone={3} size="sm" />
          <BotAvatar seed={4} tone={4} size="sm" />
          <BotAvatar seed={5} tone={5} size="sm" />
        </div>
      </GalleryState>
    </>
  );
}

const noopGalleryAction = () => undefined;

function BotDecisionCardGallery() {
  const questionCard: BotDecisionCardView = {
    id: "card-q-1",
    botId: "bot-iris",
    taskId: "task-41",
    taskNumber: 41,
    kind: "question",
    status: "pending",
    version: 1,
    payload: {
      taskId: "task-41",
      taskNumber: 41,
      title: "Safari pay button unresponsive to clicks",
      prompt: "Chrome also fails intermittently on repro. Fix only Safari this time, or both?",
      options: [
        { key: "1", label: "Fix Safari only, Chrome in a separate task" },
        { key: "2", label: "Fix both together" },
        { key: "3", label: "Hold off until I check the logs" },
      ],
      allowFreeText: true,
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const guardrailCard: BotDecisionCardView = {
    id: "card-g-1",
    botId: "bot-iris",
    taskId: "task-43",
    taskNumber: 43,
    kind: "guardrail",
    status: "pending",
    version: 1,
    payload: {
      taskId: "task-43",
      taskNumber: 43,
      title: "Add index to orders table",
      ruleId: "merge_main",
      ruleLabel: "Production writes need your approval",
      actionCommand: 'psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql',
      detail: "On cloud-1 · lock under 2 s expected · passed on staging",
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const errorCard: BotDecisionCardView = {
    id: "card-e-1",
    botId: "bot-iris",
    taskId: "task-44",
    taskNumber: 44,
    kind: "error",
    status: "pending",
    version: 1,
    payload: {
      taskId: "task-44",
      taskNumber: 44,
      title: "Upgrade vite to 7.2",
      summary: "Build fails in SSR with ERR_REQUIRE_ESM from vite-plugin-pwa 0.19.",
      meta: "Stopped after 2 retries",
      tried: [
        "Retried 2 times, same error",
        "Cleared node_modules and reinstalled, same error",
        "Pinned the plugin to 0.20-beta; type check fails",
      ],
      logRef: "task-44/build.log · line 218",
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const deliveryReadyCard: BotDecisionCardView = {
    id: "card-d-1",
    botId: "bot-iris",
    taskId: "task-41",
    taskNumber: 41,
    kind: "delivery",
    status: "pending",
    version: 1,
    payload: {
      proofId: "proof-41",
      taskId: "task-41",
      taskNumber: 41,
      title: "Safari pay button unresponsive to clicks",
      elapsedLabel: "18m elapsed",
      additions: 142,
      deletions: 38,
      summary: [
        "Trigger on pointerup instead of click, bypassing the Safari click delay",
        "Make the pay button keyboard-reachable (Enter / Space)",
        "Add two e2e tests: one for Safari, one for Chrome",
      ],
      criteria: [
        {
          id: "c1",
          text: "Safari 17: pay window opens within 300 ms of click",
          status: "verified",
          note: "e2e",
        },
        {
          id: "c2",
          text: "Chrome and Firefox behavior unchanged",
          status: "verified",
          note: "e2e",
        },
        {
          id: "c3",
          text: "VoiceOver reads the button state",
          status: "pending",
          note: "needs your check",
        },
      ],
      checks: ["Unit tests 412 passed", "e2e 18 passed", "CI passed"],
      media: [
        { id: "q1", kind: "screenshot", label: "Safari · pay page", mimeType: "image/png" },
        { id: "q2", kind: "screenshot", label: "Chrome · pay page", mimeType: "image/png" },
        {
          id: "q3",
          kind: "recording",
          label: "Recording 0:42",
          mimeType: "video/webm",
          durationLabel: "0:42",
        },
      ],
      previewState: "ready",
      previewTitle: "Live preview · pay-41",
      previewNote: "End-to-end encrypted, opens only on your trusted devices",
      files: [
        { path: "src/pay/pay-button.tsx", add: 38, del: 12, status: "modified" },
        { path: "src/pay/use-pay-click.ts", add: 64, del: 0, status: "added" },
        { path: "tests/e2e/pay-safari.spec.ts", add: 40, del: 0, status: "added" },
      ],
      totalFiles: 6,
      terminalRef: { environmentId: "env-local", coreId: "core-1", address: "t1" },
    },
    createdAt: 1_000,
    updatedAt: 1_000,
  };
  const deliveryUnavailableCard: BotDecisionCardView = {
    ...deliveryReadyCard,
    id: "card-d-2",
    payload: {
      ...deliveryReadyCard.payload,
      previewState: "unavailable",
      previewTitle: undefined,
      previewNote: "This change only touches build scripts; no runnable web service",
    },
  };
  const deliveryAsleepCard: BotDecisionCardView = {
    ...deliveryReadyCard,
    id: "card-d-3",
    payload: {
      ...deliveryReadyCard.payload,
      previewState: "asleep",
      previewTitle: "Preview asleep",
      previewNote: "Cloud environment idle for 30 min; wakes in about 5 s",
    },
  };
  const resolvedElsewhereCard: BotDecisionCardView = {
    ...guardrailCard,
    id: "card-g-2",
    status: "answered",
    version: 2,
    answer: { decision: "approve" },
    answeredBy: "iPhone",
    settledAt: 2_000,
  };
  const staleCard: BotDecisionCardView = {
    ...guardrailCard,
    id: "card-g-3",
    status: "expired",
    version: 2,
    staleReason: "Stale request · migration 0312 was applied manually by someone else",
    settledAt: 2_000,
  };

  return (
    <>
      <GalleryState title="Delivery (preview ready)">
        <BotDecisionCard
          card={deliveryReadyCard}
          onAnswer={noopGalleryAction}
          onOpenTerminal={noopGalleryAction}
          onOpenPreview={noopGalleryAction}
          onOpenFileDiff={noopGalleryAction}
          onOpenMedia={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Delivery (not previewable & asleep)">
        <div className="flex w-full flex-col gap-3">
          <BotDecisionCard
            card={deliveryUnavailableCard}
            onAnswer={noopGalleryAction}
            onOpenTerminal={noopGalleryAction}
            onOpenFileDiff={noopGalleryAction}
            onOpenMedia={noopGalleryAction}
          />
          <BotDecisionCard
            card={deliveryAsleepCard}
            onAnswer={noopGalleryAction}
            onOpenTerminal={noopGalleryAction}
            onWakePreview={noopGalleryAction}
            onOpenFileDiff={noopGalleryAction}
            onOpenMedia={noopGalleryAction}
          />
        </div>
      </GalleryState>
      <GalleryState title="Question">
        <BotDecisionCard
          card={questionCard}
          timeLabel="waiting 3 min"
          onAnswer={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Guardrail">
        <BotDecisionCard
          card={guardrailCard}
          timeLabel="waiting 1 min"
          onAnswer={noopGalleryAction}
          onOpenTerminal={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Failed">
        <BotDecisionCard
          card={errorCard}
          onAnswer={noopGalleryAction}
          onOpenTerminal={noopGalleryAction}
        />
      </GalleryState>
      <GalleryState title="Resolved elsewhere & Expired">
        <div className="flex w-full flex-col gap-3">
          <BotDecisionCard
            card={resolvedElsewhereCard}
            currentDeviceLabel="MacBook Pro"
            timeLabel="2 min ago"
          />
          <BotDecisionCard card={staleCard} onOpenTerminal={noopGalleryAction} />
        </div>
      </GalleryState>
    </>
  );
}

export const layoutEntries = {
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
  empty: {
    covers: [Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle],
    render: EmptyGallery,
  },
  item: {
    covers: [
      Item,
      ItemActions,
      ItemContent,
      ItemDescription,
      ItemFooter,
      ItemGroup,
      ItemHeader,
      ItemMedia,
      ItemSeparator,
      ItemTitle,
    ],
    render: ItemGallery,
  },
  pagination: {
    covers: [
      Pagination,
      PaginationContent,
      PaginationEllipsis,
      PaginationItem,
      PaginationLink,
      PaginationNext,
      PaginationPrevious,
      PaginationRoot,
    ],
    render: PaginationGallery,
  },
  "pane-card": { covers: [PaneCard, AgentMark], render: PaneCardGallery },
  "pane-card-chat": { covers: [PaneCard, ChatThread], render: PaneCardChatGallery },
  resizable: {
    covers: [ResizableHandle, ResizablePanel, ResizablePanelGroup],
    render: ResizableGallery,
  },
  "scroll-area": { covers: [ScrollArea, ScrollBar], render: ScrollAreaGallery },
  sidebar: {
    covers: [
      Sidebar,
      SidebarContent,
      SidebarFooter,
      SidebarGroup,
      SidebarGroupAction,
      SidebarGroupContent,
      SidebarGroupLabel,
      SidebarHeader,
      SidebarInput,
      SidebarInset,
      SidebarMenu,
      SidebarMenuAction,
      SidebarMenuBadge,
      SidebarMenuButton,
      SidebarMenuItem,
      SidebarMenuLines,
      SidebarMenuSkeleton,
      SidebarMenuSub,
      SidebarMenuSubButton,
      SidebarMenuSubItem,
      SidebarProvider,
      SidebarRail,
      SidebarSeparator,
      SidebarTrigger,
    ],
    render: SidebarGallery,
  },
  "bot-avatar": { covers: [BotAvatar], render: BotAvatarGallery },
  "bot-decision-card": { covers: [BotDecisionCard], render: BotDecisionCardGallery },
  "split-sidebar": { covers: [SplitSidebar], render: SplitSidebarGallery },
  tabs: {
    covers: [Tabs, TabsContent, TabsList, TabsTrigger, FlatTabsList],
    render: TabsGallery,
  },
} satisfies GalleryGroup;
