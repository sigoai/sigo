import {
  Calendar,
  CalendarDayButton,
  DatePicker,
  DatePickerFooter,
  DatePickerShortcuts,
  DateRangePicker,
  FlatSelectContent,
  FlatSelectTrigger,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { galleryDate } from "../fixtures.ts";
import { GalleryBox, GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;

const SELECT_OPTIONS = [
  { value: "mac", label: "MacBook Pro" },
  { value: "mini", label: "Mac mini" },
  { value: "linux", label: "Linux server", disabled: true },
];

function SelectGallery() {
  return (
    <>
      <GalleryState title="Options array" code="options">
        <GalleryBox>
          <Select options={SELECT_OPTIONS} defaultValue="mac" label="Computer" />
        </GalleryBox>
        <GalleryBox>
          <Select options={SELECT_OPTIONS} placeholder="Select computer" label="Select computer" />
        </GalleryBox>
        <GalleryBox>
          <Select options={SELECT_OPTIONS} defaultValue="mac" label="Error" hasError />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Trigger variants">
        {(["unstyled", "bordered", "filled"] as const).map((variant) => (
          <GalleryBox key={variant}>
            <Select defaultValue="mac">
              <SelectTrigger variant={variant} size="default" aria-label={`Variant ${variant}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="mac">MacBook Pro</SelectItem>
              </SelectContent>
            </Select>
          </GalleryBox>
        ))}
      </GalleryState>
      <GalleryState title="Flat trigger and disabled" code="FlatSelectTrigger">
        <GalleryBox>
          <Select defaultValue="mac">
            <FlatSelectTrigger variant="bordered" size="sm" aria-label="Flat">
              <SelectValue />
            </FlatSelectTrigger>
            <SelectContent>
              <SelectItem value="mac">MacBook Pro</SelectItem>
            </SelectContent>
          </Select>
        </GalleryBox>
        <GalleryBox>
          <Select defaultValue="mac" disabled>
            <SelectTrigger variant="bordered" size="default" aria-label="Disabled">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="mac">MacBook Pro</SelectItem>
            </SelectContent>
          </Select>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function SelectOpenGallery() {
  return (
    <GalleryState title="Open: groups, labels, separator, disabled item">
      <GalleryBox>
        <Select defaultValue="mac" open>
          <SelectTrigger variant="bordered" size="default" aria-label="Computer">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectScrollUpButton />
            <SelectGroup>
              <SelectLabel>Computers</SelectLabel>
              <SelectItem value="mac">MacBook Pro</SelectItem>
              <SelectItem value="mini">Mac mini</SelectItem>
            </SelectGroup>
            <SelectSeparator />
            <SelectGroup>
              <SelectLabel>Servers</SelectLabel>
              <SelectItem value="linux" disabled>
                Linux server
              </SelectItem>
            </SelectGroup>
            <SelectScrollDownButton />
          </SelectContent>
        </Select>
      </GalleryBox>
    </GalleryState>
  );
}

function FlatSelectOpenGallery() {
  return (
    <GalleryState title="Open">
      <GalleryBox>
        <Select defaultValue="mac" open>
          <FlatSelectTrigger variant="bordered" size="sm" aria-label="Computer">
            <SelectValue />
          </FlatSelectTrigger>
          <FlatSelectContent>
            <SelectItem value="mac">MacBook Pro</SelectItem>
            <SelectItem value="mini">Mac mini</SelectItem>
          </FlatSelectContent>
        </Select>
      </GalleryBox>
    </GalleryState>
  );
}

function CalendarGallery() {
  return (
    <>
      <GalleryState title="Single">
        <Calendar
          mode="single"
          defaultMonth={galleryDate(1)}
          selected={galleryDate(20)}
          components={{ DayButton: CalendarDayButton }}
        />
      </GalleryState>
      <GalleryState title="Range">
        <Calendar
          mode="range"
          defaultMonth={galleryDate(1)}
          selected={{ from: galleryDate(10), to: galleryDate(14) }}
        />
      </GalleryState>
    </>
  );
}

const SHORTCUTS = [
  { label: "Last 7 days", value: { from: galleryDate(13), to: galleryDate(20) } },
  { label: "This month", value: { from: galleryDate(1), to: galleryDate(30) } },
];

function DatePickerGallery() {
  return (
    <>
      <GalleryState title="Empty, selected, disabled">
        <DatePicker placeholder="Select date" />
        <DatePicker value={galleryDate(20)} />
        <DatePicker value={galleryDate(20)} disabled />
      </GalleryState>
      <GalleryState title="Range">
        <DateRangePicker value={{ from: galleryDate(10), to: galleryDate(14) }} />
        <DateRangePicker placeholder="Select range" />
      </GalleryState>
      <GalleryState title="Shortcuts and footer">
        <GalleryBox>
          <DatePickerShortcuts shortcuts={SHORTCUTS} onSelect={noop} />
        </GalleryBox>
        <GalleryBox>
          <DatePickerFooter onCancel={noop} onConfirm={noop} />
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function DatePickerOpenGallery() {
  return (
    <GalleryState title="Open">
      <div data-gallery-trigger>
        <DatePicker value={galleryDate(20)} shortcuts={SHORTCUTS} showFooter />
      </div>
    </GalleryState>
  );
}

export const formPickerEntries = {
  calendar: { covers: [Calendar, CalendarDayButton], render: CalendarGallery },
  "date-picker": {
    covers: [DatePicker, DateRangePicker, DatePickerFooter, DatePickerShortcuts],
    render: DatePickerGallery,
  },
  "date-picker-open": { covers: [DatePicker], render: DatePickerOpenGallery },
  "flat-select-open": {
    covers: [FlatSelectContent, FlatSelectTrigger],
    render: FlatSelectOpenGallery,
  },
  select: {
    covers: [Select, SelectTrigger, SelectValue, SelectContent, SelectItem, FlatSelectTrigger],
    render: SelectGallery,
  },
  "select-open": {
    covers: [
      Select,
      SelectContent,
      SelectGroup,
      SelectItem,
      SelectLabel,
      SelectScrollDownButton,
      SelectScrollUpButton,
      SelectSeparator,
      SelectTrigger,
      SelectValue,
    ],
    render: SelectOpenGallery,
  },
} satisfies GalleryGroup;
