import { Folder, GitBranch, PlusIcon } from "lucide-react";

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
  nestGuideLevels,
  SplitSidebar,
  SplitSidebarNestGuide,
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

// Sidebar rows (decision 0149): 30px rows with an 18px mark slot, nested rows 26px on the rounded-elbow guide.
const GALLERY_WORKTREES = ["sigo-13", "desktop-fix"] as const;
const GALLERY_HELPERS = [
  { title: "Run e2e regression", depth: 1 },
  { title: "e2e shard 2", depth: 2 },
  { title: "Compare API docs", depth: 1 },
] as const;
const GALLERY_HELPER_DEPTHS = GALLERY_HELPERS.map(({ depth }) => depth);

function SplitSidebarGallery() {
  return (
    <GalleryState title="Top collapsed / expanded (Spaces above Inbox)">
      {[false, true].map((topOpen) => (
        <div key={String(topOpen)} className="flex h-120 w-66 rounded-card bg-surface-ground py-2">
          <SplitSidebar
            aria-label={topOpen ? "Sidebar (Spaces expanded)" : "Sidebar (Spaces collapsed)"}
            top={{
              title: "Spaces",
              defaultOpen: topOpen,
              content: (
                <div className="flex flex-col gap-0.5">
                  {GALLERY_SPACES.map((name, index) => (
                    <div key={name} className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        className="flex h-7.5 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-body text-fg hover:bg-fill-hover"
                      >
                        <span
                          aria-hidden="true"
                          className="grid w-4.5 flex-none place-items-center text-fg-subtle"
                        >
                          <Folder className="size-3.75" />
                        </span>
                        {name}
                      </button>
                      {index === 0 &&
                        GALLERY_WORKTREES.map((worktree, child) => (
                          <button
                            key={worktree}
                            type="button"
                            className="relative flex h-6.5 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent pr-2 pl-8.5 text-left text-body text-fg-muted hover:bg-fill-hover"
                          >
                            <SplitSidebarNestGuide
                              continues={[child < GALLERY_WORKTREES.length - 1]}
                            />
                            <GitBranch
                              aria-hidden="true"
                              className="size-3.5 flex-none text-fg-subtle"
                            />
                            {worktree}
                          </button>
                        ))}
                    </div>
                  ))}
                </div>
              ),
            }}
            bottom={{
              title: "Inbox",
              adornment: <Badge size="sm">2</Badge>,
              content: (
                <div className="flex flex-col gap-0.5">
                  {GALLERY_TERMINALS.map((terminal, index) => {
                    const head = terminal.name.split(" · ")[0];
                    return (
                      <div key={terminal.id} className="flex flex-col gap-0.5">
                        <button
                          type="button"
                          className="flex h-7.5 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-left text-body text-fg hover:bg-fill-hover"
                        >
                          <span className="grid w-4.5 flex-none place-items-center">
                            <AgentMark agent={head === "zsh" ? null : head} />
                          </span>
                          <span className="min-w-0 flex-1 truncate">{terminal.name}</span>
                          <span className="flex-none text-caption text-fg-subtle">
                            {terminal.updated}
                          </span>
                          <StatusDot status={terminal.status} />
                        </button>
                        {index === 0 &&
                          GALLERY_HELPERS.map(({ title, depth }, child) => (
                            <button
                              key={title}
                              type="button"
                              style={{
                                paddingInlineStart: `calc(var(--spacing) * ${8.5 + 3.5 * (depth - 1)})`,
                              }}
                              className="relative flex h-6.5 cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent pr-2 text-left text-body text-fg-muted hover:bg-fill-hover"
                            >
                              <SplitSidebarNestGuide
                                continues={nestGuideLevels(GALLERY_HELPER_DEPTHS, child)}
                              />
                              <AgentMark agent="claude" size="sm" />
                              <span className="min-w-0 flex-1 truncate">{title}</span>
                            </button>
                          ))}
                      </div>
                    );
                  })}
                </div>
              ),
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
  "split-sidebar": {
    covers: [RailScrollArea, SplitSidebar, SplitSidebarNestGuide],
    render: SplitSidebarGallery,
  },
} satisfies GalleryGroup;
