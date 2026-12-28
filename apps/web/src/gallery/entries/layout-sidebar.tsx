import { Folder, GitBranch, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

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
  NestGuide,
  nestGuideLevels,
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

function NestGuideGallery() {
  return (
    <GalleryState title="Worktrees under a Space, helpers under an agent">
      <RailScrollArea className="w-58 rounded-card bg-surface-ground p-2">
        <NestedRow icon={<Folder className="size-3.75" />}>{GALLERY_SPACES[0]}</NestedRow>
        {GALLERY_WORKTREES.map((worktree, child) => (
          <NestedRow
            key={worktree}
            continues={[child < GALLERY_WORKTREES.length - 1]}
            icon={<GitBranch className="size-3.5" />}
          >
            {worktree}
          </NestedRow>
        ))}
        <NestedRow icon={<AgentMark agent="claude" />}>{GALLERY_TERMINALS[0]?.name}</NestedRow>
        {GALLERY_HELPERS.map(({ title }, child) => (
          <NestedRow
            key={title}
            continues={nestGuideLevels(GALLERY_HELPER_DEPTHS, child)}
            icon={<AgentMark agent="claude" size="sm" />}
          >
            {title}
          </NestedRow>
        ))}
      </RailScrollArea>
    </GalleryState>
  );
}

function NestedRow({
  continues,
  icon,
  children,
}: {
  continues?: readonly boolean[];
  icon: ReactNode;
  children: ReactNode;
}) {
  const depth = continues?.length ?? 0;
  return (
    <div
      style={{ paddingInlineStart: `calc(var(--spacing) * ${depth === 0 ? 2 : 5 + 3.5 * depth})` }}
      className="relative flex h-6.5 items-center gap-2 pr-2 text-body text-fg"
    >
      {continues && <NestGuide continues={continues} />}
      <span aria-hidden="true" className="grid w-4.5 flex-none place-items-center text-fg-subtle">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </div>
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
  "nest-guide": {
    covers: [RailScrollArea, NestGuide],
    render: NestGuideGallery,
  },
} satisfies GalleryGroup;
