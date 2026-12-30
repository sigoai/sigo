import { BoldIcon, ItalicIcon, PlusIcon, TerminalIcon, UnderlineIcon } from "lucide-react";

import {
  Badge,
  Button,
  ButtonGroup,
  ButtonGroupSeparator,
  ButtonGroupText,
  FlatBadge,
  FlatButton,
  FlatToggleGroup,
  Kbd,
  KbdGroup,
  LoadingMark,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
  Spinner,
  StatusDot,
  StatusLabel,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const BUTTON_VARIANTS = [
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
        <Button variant="primary" disabled>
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
        <Button type="button" variant="primary" size="small" className="gap-1.5">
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

export const actionButtonEntries = {
  badge: { covers: [Badge, FlatBadge], render: BadgeGallery },
  button: { covers: [Button, FlatButton], render: ButtonGallery },
  "button-group": {
    covers: [ButtonGroup, ButtonGroupSeparator, ButtonGroupText],
    render: ButtonGroupGallery,
  },
  kbd: { covers: [Kbd, KbdGroup], render: KbdGallery },
  "segmented-toggle-group": {
    covers: [SegmentedToggleGroup, SegmentedToggleGroupItem],
    render: SegmentedToggleGroupGallery,
  },
  "loading-mark": { covers: [LoadingMark], render: LoadingMark },
  spinner: { covers: [Spinner], render: SpinnerGallery },
  "status-badge": { covers: [StatusDot, StatusLabel], render: StatusBadgeGallery },
  toggle: { covers: [Toggle], render: ToggleGallery },
  "toggle-group": {
    covers: [ToggleGroup, ToggleGroupItem, FlatToggleGroup],
    render: ToggleGroupGallery,
  },
} satisfies GalleryGroup;
