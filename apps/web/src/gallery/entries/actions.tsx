import { BoldIcon, ItalicIcon, PlusIcon, TerminalIcon, UnderlineIcon } from "lucide-react";

import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarImage,
  Badge,
  Button,
  ButtonGroup,
  ButtonGroupSeparator,
  ButtonGroupText,
  FlatBadge,
  FlatButton,
  FlatToggleGroup,
  Icon,
  Kbd,
  KbdGroup,
  Label,
  Progress,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
  Separator,
  Skeleton,
  InitialTile,
  Spinner,
  StatusDot,
  StatusLabel,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
  UnreadTitle,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_AVATAR_SRC, GALLERY_SPACES } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

const BUTTON_VARIANTS = [
  "accent",
  "primary",
  "secondary",
  "float",
  "outline",
  "ghost",
  "link",
  "destructive",
] as const;
const BUTTON_SIZES = ["small", "regular", "large"] as const;
const STATUSES = ["attention", "active", "done", "idle"] as const;

function ButtonGallery() {
  return (
    <>
      <GalleryState title="Variants">
        {BUTTON_VARIANTS.map((variant) => (
          <Button key={variant} variant={variant}>
            {variant}
          </Button>
        ))}
      </GalleryState>
      <GalleryState title="Sizes">
        {BUTTON_SIZES.map((size) => (
          <Button key={size} size={size} leftIcon={<PlusIcon aria-hidden="true" />}>
            New terminal
          </Button>
        ))}
      </GalleryState>
      <GalleryState title="Icon only">
        {BUTTON_SIZES.map((size) => (
          <Button key={size} size={size} iconOnly aria-label="New terminal">
            <PlusIcon aria-hidden="true" />
          </Button>
        ))}
      </GalleryState>
      <GalleryState title="Disabled and loading">
        <Button disabled>Disabled</Button>
        <Button variant="accent" disabled>
          Disabled
        </Button>
        <Button loading>Saving</Button>
      </GalleryState>
      <GalleryState title="Flat wrapper" code="FlatButton">
        <FlatButton>Flat button</FlatButton>
        <FlatButton variant="outline" size="small">
          Flat small
        </FlatButton>
      </GalleryState>
    </>
  );
}

const BADGE_COLORS = ["default", "brand", "orange", "green", "accent", "red"] as const;

function BadgeGallery() {
  return (
    <>
      {(["default", "secondary", "outline"] as const).map((variant) => (
        <GalleryState key={variant} title={`Variant ${variant}`}>
          {BADGE_COLORS.map((color) => (
            <Badge key={color} variant={variant} color={color}>
              {color}
            </Badge>
          ))}
        </GalleryState>
      ))}
      <GalleryState title="Sizes">
        <Badge size="sm">Sm</Badge>
        <Badge size="md">Md</Badge>
        <Badge size="lg">Lg</Badge>
        <Badge color="accent" leftIcon={<TerminalIcon aria-hidden="true" />}>
          With icon
        </Badge>
      </GalleryState>
      <GalleryState title="Flat wrapper" code="FlatBadge">
        <FlatBadge>Flat badge</FlatBadge>
      </GalleryState>
    </>
  );
}

function ButtonGroupGallery() {
  return (
    <>
      <GalleryState title="Horizontal">
        <ButtonGroup>
          <Button variant="outline">Left</Button>
          <Button variant="outline">Center</Button>
          <Button variant="outline">Right</Button>
        </ButtonGroup>
        <ButtonGroup>
          <ButtonGroupText>Prefix</ButtonGroupText>
          <ButtonGroupSeparator />
          <Button variant="outline">Action</Button>
        </ButtonGroup>
      </GalleryState>
      <GalleryState title="Vertical">
        <ButtonGroup orientation="vertical">
          <Button variant="outline">Top</Button>
          <Button variant="outline">Bottom</Button>
        </ButtonGroup>
      </GalleryState>
    </>
  );
}

function ToggleGallery() {
  return (
    <>
      {(["default", "outline", "text"] as const).map((variant) => (
        <GalleryState key={variant} title={`Variant ${variant}`}>
          <Toggle
            variant={variant}
            label="Unselected"
            iconInstance={<BoldIcon aria-hidden="true" />}
          />
          <Toggle
            variant={variant}
            defaultChecked
            label="Selected"
            iconInstance={<ItalicIcon aria-hidden="true" />}
          />
          <Toggle variant={variant} disabled label="Disabled" />
          <Toggle
            variant={variant}
            aria-label="Icon only"
            iconInstance={<UnderlineIcon aria-hidden="true" />}
          />
        </GalleryState>
      ))}
      <GalleryState title="Sizes">
        {(["sm", "default", "lg"] as const).map((size) => (
          <Toggle key={size} size={size} defaultChecked label={`Size ${size}`} />
        ))}
      </GalleryState>
    </>
  );
}

function ToggleGroupGallery() {
  return (
    <>
      <GalleryState title="Single">
        <ToggleGroup type="single" defaultValue="list" aria-label="View">
          <ToggleGroupItem value="list">List</ToggleGroupItem>
          <ToggleGroupItem value="grid">Grid</ToggleGroupItem>
          <ToggleGroupItem value="tree">Tree</ToggleGroupItem>
        </ToggleGroup>
      </GalleryState>
      <GalleryState title="Multiple outline">
        <ToggleGroup type="multiple" variant="outline" defaultValue={["b"]} aria-label="Text style">
          <ToggleGroupItem value="b" aria-label="Bold">
            <BoldIcon aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="i" aria-label="Italic">
            <ItalicIcon aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="u" aria-label="Underline" disabled>
            <UnderlineIcon aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      </GalleryState>
      <GalleryState title="Flat wrapper" code="FlatToggleGroup">
        <FlatToggleGroup type="single" variant="text" defaultValue="all" aria-label="Filter">
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="mine">Mine</ToggleGroupItem>
        </FlatToggleGroup>
      </GalleryState>
    </>
  );
}

function SegmentedToggleGroupGallery() {
  return (
    <>
      <GalleryState title="Size" code="xs">
        <SegmentedToggleGroup type="single" defaultValue="usd" aria-label="Unit">
          <SegmentedToggleGroupItem value="usd">$</SegmentedToggleGroupItem>
          <SegmentedToggleGroupItem value="pct">%</SegmentedToggleGroupItem>
        </SegmentedToggleGroup>
      </GalleryState>
      <GalleryState title="Size" code="sm">
        <SegmentedToggleGroup
          type="single"
          segmentSize="sm"
          defaultValue="comfortable"
          aria-label="Density"
        >
          <SegmentedToggleGroupItem value="comfortable">Comfortable</SegmentedToggleGroupItem>
          <SegmentedToggleGroupItem value="compact">Compact</SegmentedToggleGroupItem>
        </SegmentedToggleGroup>
      </GalleryState>
    </>
  );
}

function KbdGallery() {
  return (
    <>
      <GalleryState title="Default key and shortcut">
        <Kbd>⎋</Kbd>
        <KbdGroup>
          <Kbd>⌘</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
      </GalleryState>
      <GalleryState title="Capsule and plain variants">
        <Kbd variant="capsule">Shift+Escape</Kbd>
        <Button type="button" variant="accent" size="small" className="gap-1.5">
          Create
          <Kbd variant="plain">⌘↵</Kbd>
        </Button>
      </GalleryState>
    </>
  );
}

function SpinnerGallery() {
  return (
    <GalleryState title="Default and large">
      <Spinner label="Loading" />
      <Spinner className="size-6" label="Loading" />
    </GalleryState>
  );
}

function StatusBadgeGallery() {
  return (
    <>
      <GalleryState title="Status glyph" code="glyph">
        {STATUSES.map((status) => (
          <span key={status} className="flex items-center gap-1">
            <StatusDot status={status} />
            <StatusLabel status={status} />
          </span>
        ))}
      </GalleryState>
      <GalleryState title="Dot and custom label">
        {STATUSES.map((status) => (
          <span key={status} className="flex items-center gap-1">
            <StatusDot status={status} variant="dot" />
            <StatusLabel status={status}>{`Status ${status}`}</StatusLabel>
          </span>
        ))}
      </GalleryState>
    </>
  );
}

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

export const actionEntries = {
  avatar: {
    covers: [Avatar, AvatarBadge, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarImage],
    render: AvatarGallery,
  },
  badge: { covers: [Badge, FlatBadge], render: BadgeGallery },
  button: { covers: [Button, FlatButton], render: ButtonGallery },
  "button-group": {
    covers: [ButtonGroup, ButtonGroupSeparator, ButtonGroupText],
    render: ButtonGroupGallery,
  },
  icon: { covers: [Icon], render: IconGallery },
  kbd: { covers: [Kbd, KbdGroup], render: KbdGallery },
  label: { covers: [Label], render: LabelGallery },
  progress: { covers: [Progress], render: ProgressGallery },
  "segmented-toggle-group": {
    covers: [SegmentedToggleGroup, SegmentedToggleGroupItem],
    render: SegmentedToggleGroupGallery,
  },
  separator: { covers: [Separator], render: SeparatorGallery },
  skeleton: { covers: [Skeleton], render: SkeletonGallery },
  "initial-tile": { covers: [InitialTile], render: InitialTileGallery },
  spinner: { covers: [Spinner], render: SpinnerGallery },
  "status-badge": { covers: [StatusDot, StatusLabel], render: StatusBadgeGallery },
  toggle: { covers: [Toggle], render: ToggleGallery },
  "toggle-group": {
    covers: [ToggleGroup, ToggleGroupItem, FlatToggleGroup],
    render: ToggleGroupGallery,
  },
  "unread-title": { covers: [UnreadTitle], render: UnreadTitleGallery },
} satisfies GalleryGroup;
