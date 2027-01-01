import {
  BotAvatar,
  BrandMark,
  FlatTabsList,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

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
      <GalleryState title="Working: the dots close and open, then rest">
        <div className="flex items-center gap-3">
          <BotAvatar seed={1} tone={1} size="sm" working />
          <BotAvatar seed={3} tone={3} size="md" working row={1} />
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

function BrandMarkGallery() {
  return (
    <GalleryState title="Model providers and connected services" code="BrandMark">
      <div className="flex items-center gap-3 text-fg">
        {(["anthropic", "openai", "gemini", "github", "linear", "sentry", "slack"] as const).map(
          (brand) => (
            <BrandMark key={brand} brand={brand} />
          ),
        )}
      </div>
    </GalleryState>
  );
}

export const layoutTabEntries = {
  "bot-avatar": { covers: [BotAvatar], render: BotAvatarGallery },
  "brand-mark": { covers: [BrandMark], render: BrandMarkGallery },
  tabs: {
    covers: [Tabs, TabsContent, TabsList, TabsTrigger, FlatTabsList],
    render: TabsGallery,
  },
} satisfies GalleryGroup;
