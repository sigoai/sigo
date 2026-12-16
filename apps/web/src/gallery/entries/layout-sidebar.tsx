import { PlusIcon } from "lucide-react";

import {
  AgentMark,
  Avatar,
  AvatarFallback,
  Badge,
  InitialTile,
  RailScrollArea,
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
  SplitSidebar,
  StatusDot,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_SPACES, GALLERY_TERMINALS } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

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

export const layoutSidebarEntries = {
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
  "split-sidebar": { covers: [RailScrollArea, SplitSidebar], render: SplitSidebarGallery },
} satisfies GalleryGroup;
