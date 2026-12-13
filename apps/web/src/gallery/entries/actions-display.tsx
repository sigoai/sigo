import { TerminalIcon } from "lucide-react";

import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
  Icon,
  InitialTile,
  Label,
  Progress,
  Separator,
  Skeleton,
  UnreadTitle,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_AVATAR_SRC, GALLERY_SPACES } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

function InitialTileGallery() {
  return (
    <>
      <GalleryState title="Four tones">
        {([1, 2, 3, 4] as const).map((tone) => (
          <InitialTile key={tone} name={`Space ${tone}`} tone={tone} />
        ))}
      </GalleryState>
      <GalleryState title="Tone by name">
        {GALLERY_SPACES.map((name) => (
          <span key={name} className="flex items-center gap-1.5">
            <InitialTile name={name} />
            {name}
          </span>
        ))}
      </GalleryState>
    </>
  );
}

function UnreadTitleGallery() {
  return (
    <GalleryState title="Unread and read">
      <UnreadTitle unread>claude · sigo needs you</UnreadTitle>
      <UnreadTitle unread={false}>codex · relay done</UnreadTitle>
    </GalleryState>
  );
}

function IconGallery() {
  return (
    <GalleryState title="Component icon">
      <Icon icon={TerminalIcon} className="size-4" aria-hidden="true" />
      <Icon icon={TerminalIcon} className="size-6 text-accent" aria-hidden="true" />
    </GalleryState>
  );
}

function AvatarGallery() {
  return (
    <>
      <GalleryState title="Sizes and fallback">
        {(["sm", "default", "lg"] as const).map((size) => (
          <Avatar key={size} size={size}>
            <AvatarFallback>AL</AvatarFallback>
          </Avatar>
        ))}
        <Avatar>
          <AvatarImage src={GALLERY_AVATAR_SRC} alt="Avatar" />
          <AvatarFallback>IM</AvatarFallback>
        </Avatar>
      </GalleryState>
      <GalleryState title="Badge and group">
        <Avatar>
          <AvatarFallback>ON</AvatarFallback>
          <AvatarBadge />
        </Avatar>
        <AvatarGroup>
          <Avatar>
            <AvatarFallback>A</AvatarFallback>
          </Avatar>
          <Avatar>
            <AvatarFallback>B</AvatarFallback>
          </Avatar>
          <AvatarGroupCount>+3</AvatarGroupCount>
        </AvatarGroup>
      </GalleryState>
    </>
  );
}

function SkeletonGallery() {
  return (
    <GalleryState title="Lines and block">
      <div className="flex w-80 flex-col gap-2">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-20 w-full" />
      </div>
    </GalleryState>
  );
}

function ProgressGallery() {
  return (
    <GalleryState title="0 / 40 / 100">
      {[0, 40, 100].map((value) => (
        <div key={value} className="w-60">
          <Progress value={value} aria-label={`Progress ${value}`} />
        </div>
      ))}
    </GalleryState>
  );
}

function SeparatorGallery() {
  return (
    <>
      <GalleryState title="Horizontal">
        <div className="w-80">
          Top
          <Separator className="my-2" />
          Bottom
        </div>
      </GalleryState>
      <GalleryState title="Vertical">
        <div className="flex h-6 items-center gap-2">
          Left
          <Separator orientation="vertical" />
          Right
        </div>
      </GalleryState>
    </>
  );
}

function LabelGallery() {
  return (
    <GalleryState title="Associated with input">
      <div className="flex items-center gap-2">
        <input id="gallery-label-input" type="checkbox" />
        <Label htmlFor="gallery-label-input">Receive notifications</Label>
      </div>
    </GalleryState>
  );
}

export const actionDisplayEntries = {
  avatar: {
    covers: [Avatar, AvatarBadge, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarImage],
    render: AvatarGallery,
  },
  icon: { covers: [Icon], render: IconGallery },
  label: { covers: [Label], render: LabelGallery },
  progress: { covers: [Progress], render: ProgressGallery },
  separator: { covers: [Separator], render: SeparatorGallery },
  skeleton: { covers: [Skeleton], render: SkeletonGallery },
  "initial-tile": { covers: [InitialTile], render: InitialTileGallery },
  "unread-title": { covers: [UnreadTitle], render: UnreadTitleGallery },
} satisfies GalleryGroup;
