import { SearchIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";

import {
  Calendar,
  CalendarDayButton,
  Checkbox,
  DatePicker,
  DatePickerFooter,
  DatePickerShortcuts,
  DateRangePicker,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldTitle,
  FlatInputGroup,
  FlatNumberField,
  FlatSelectContent,
  FlatSelectTrigger,
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
  NumberField,
  RadioGroup,
  RadioGroupItem,
  RadioGroupRow,
  RatioSlider,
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
  Slider,
  SuffixDivider,
  Switch,
  Textarea,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { galleryDate } from "../fixtures.ts";
import { GalleryBox, GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;

function CheckboxGallery() {
  return (
    <>
      {(["sm", "md"] as const).map((size) => (
        <GalleryState key={size} title={`Size ${size}`}>
          <Checkbox size={size} aria-label="Unchecked" />
          <Checkbox size={size} defaultChecked aria-label="Checked" />
          <Checkbox size={size} checked="indeterminate" aria-label="Indeterminate" />
          <Checkbox size={size} disabled aria-label="Disabled" />
          <Checkbox size={size} disabled defaultChecked aria-label="Disabled checked" />
        </GalleryState>
      ))}
    </>
  );
}

function SwitchGallery() {
  return (
    <>
      {(["sm", "md"] as const).map((size) => (
        <GalleryState key={size} title={`Size ${size}`}>
          <Switch size={size} aria-label="Off" />
          <Switch size={size} defaultChecked aria-label="On" />
          <Switch size={size} disabled aria-label="Disabled" />
        </GalleryState>
      ))}
      <GalleryState title="With label and description">
        <Switch
          label="Notify when done"
          description="Push to your phone when a terminal needs you"
          defaultChecked
        />
      </GalleryState>
      <GalleryState title="Segmented" code="segmented">
        <Switch variant="segmented" options={["List", "Grid"]} aria-label="View" />
        <Switch variant="segmented" options={["List", "Grid"]} defaultChecked aria-label="View" />
      </GalleryState>
    </>
  );
}

function RadioGroupGallery() {
  return (
    <>
      <GalleryState title="Radio dot">
        <RadioGroup defaultValue="system" aria-label="Theme">
          {[
            ["system", "System"],
            ["light", "Light"],
            ["dark", "Dark"],
          ].map(([value, label]) => (
            <div key={value} className="flex items-center gap-2">
              <RadioGroupItem value={value ?? ""} id={`gallery-radio-${value}`} />
              <label htmlFor={`gallery-radio-${value}`}>{label}</label>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <RadioGroupItem value="off" id="gallery-radio-off" disabled />
            <label htmlFor="gallery-radio-off">Disabled</label>
          </div>
        </RadioGroup>
      </GalleryState>
      <GalleryState title="Full row">
        <GalleryBox>
          <RadioGroup defaultValue="b" aria-label="Terminal">
            <RadioGroupRow value="a">claude · sigo</RadioGroupRow>
            <RadioGroupRow value="b">codex · relay</RadioGroupRow>
            <RadioGroupRow value="c" disabled>
              zsh · herdr
            </RadioGroupRow>
          </RadioGroup>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function SliderGallery() {
  return (
    <>
      <GalleryState title="Single value and range">
        <GalleryBox>
          <Slider defaultValue={[40]} max={100} thumbAriaLabel="Font size" />
        </GalleryBox>
        <GalleryBox>
          <Slider defaultValue={[20, 70]} max={100} thumbAriaLabel="Range" />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Disabled">
        <GalleryBox>
          <Slider defaultValue={[60]} max={100} disabled thumbAriaLabel="Disabled" />
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function RatioSliderGallery() {
  const [value, setValue] = useState(50);
  return (
    <>
      <GalleryState title="50%">
        <GalleryBox>
          <RatioSlider value={value} onChange={setValue} ariaLabel="Split ratio" />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Disabled 20%">
        <GalleryBox>
          <RatioSlider value={20} onChange={noop} disabled ariaLabel="Disabled ratio" />
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function InputGallery() {
  return (
    <>
      <GalleryState title="Sizes">
        {(["sm", "md", "lg"] as const).map((size) => (
          <GalleryBox key={size}>
            <Input size={size} placeholder={`Size ${size}`} aria-label={`Size ${size}`} />
          </GalleryBox>
        ))}
      </GalleryState>
      <GalleryState title="Label, hint, and icon">
        <GalleryBox>
          <Input label="Computer name" hint="Shown on other devices" defaultValue="MacBook Pro" />
        </GalleryBox>
        <GalleryBox>
          <Input
            leftIcon={<SearchIcon aria-hidden="true" />}
            placeholder="Search terminals"
            aria-label="Search terminals"
          />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Error and disabled">
        <GalleryBox>
          <Input label="Relay URL" error="Invalid URL format" defaultValue="relay" />
        </GalleryBox>
        <GalleryBox>
          <Input label="Disabled" disabled defaultValue="Not editable" />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="bare and inside">
        <GalleryBox>
          <Input variant="bare" placeholder="Borderless" aria-label="Borderless" />
        </GalleryBox>
        <GalleryBox>
          <Input
            variant="inside"
            destructive
            defaultValue="Inline error"
            aria-label="Inline error"
          />
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function InputGroupGallery() {
  return (
    <>
      <GalleryState title="Prefix and suffix">
        <GalleryBox>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput placeholder="Search" aria-label="Search" />
            <InputGroupAddon align="inline-end">
              <InputGroupText>12 items</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
        </GalleryBox>
        <GalleryBox>
          <InputGroup>
            <InputGroupInput defaultValue="relay.example.com" aria-label="Relay" />
            <InputGroupAddon align="inline-end">
              <InputGroupButton>Copy</InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Multiline">
        <GalleryBox>
          <InputGroup>
            <InputGroupTextarea placeholder="Reply to agent" aria-label="Reply" />
            <InputGroupAddon align="block-end">
              <InputGroupButton size="sm">Send</InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Flat wrapper" code="FlatInputGroup">
        <GalleryBox>
          <FlatInputGroup>
            <InputGroupInput placeholder="Flat" aria-label="Flat" />
          </FlatInputGroup>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function InputOTPGallery() {
  return (
    <>
      <GalleryState title="Grouped">
        <InputOTP maxLength={6} defaultValue="1234" aria-label="One-time code">
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
            <InputOTPSlot index={2} />
          </InputOTPGroup>
          <InputOTPSeparator />
          <InputOTPGroup>
            <InputOTPSlot index={3} />
            <InputOTPSlot index={4} />
            <InputOTPSlot index={5} />
          </InputOTPGroup>
        </InputOTP>
      </GalleryState>
      <GalleryState title="Separated">
        <InputOTP maxLength={4} defaultValue="12" aria-label="Verification code">
          <InputOTPGroup>
            {[0, 1, 2, 3].map((index) => (
              <InputOTPSlot key={index} index={index} variant="separated" />
            ))}
          </InputOTPGroup>
        </InputOTP>
      </GalleryState>
    </>
  );
}

function TextareaGallery() {
  return (
    <>
      <GalleryState title="Default and filled">
        <GalleryBox>
          <Textarea placeholder="Write something" aria-label="Empty" />
        </GalleryBox>
        <GalleryBox>
          <Textarea defaultValue={"First line\nSecond line"} aria-label="Filled" />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Disabled">
        <GalleryBox>
          <Textarea disabled defaultValue="Cannot edit" aria-label="Disabled" />
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function NativeSelectGallery() {
  return (
    <GalleryState title="Default, small, disabled">
      {(["default", "sm"] as const).map((size) => (
        <NativeSelect key={size} size={size} defaultValue="mac" aria-label={`Computer ${size}`}>
          <NativeSelectOptGroup label="Computers">
            <NativeSelectOption value="mac">MacBook Pro</NativeSelectOption>
            <NativeSelectOption value="mini">Mac mini</NativeSelectOption>
          </NativeSelectOptGroup>
        </NativeSelect>
      ))}
      <NativeSelect disabled aria-label="Disabled">
        <NativeSelectOption value="x">Disabled</NativeSelectOption>
      </NativeSelect>
    </GalleryState>
  );
}

function NumberFieldGallery() {
  const [value, setValue] = useState("13");
  return (
    <>
      <GalleryState title="Layouts">
        {(["stacked", "inline", "floating"] as const).map((layout) => (
          <GalleryBox key={layout}>
            <NumberField
              label={`Font size ${layout}`}
              layout={layout}
              value={value}
              onChange={setValue}
            />
          </GalleryBox>
        ))}
      </GalleryState>
      <GalleryState title="Suffix, error, disabled">
        <GalleryBox>
          <NumberField
            label="Interval"
            value="30"
            onChange={noop}
            suffix={
              <>
                <SuffixDivider />s
              </>
            }
          />
        </GalleryBox>
        <GalleryBox>
          <NumberField label="Port" value="99999" onChange={noop} error="Port out of range" />
        </GalleryBox>
        <GalleryBox>
          <NumberField label="Disabled" value="8" onChange={noop} disabled />
        </GalleryBox>
      </GalleryState>
      <GalleryState title="Flat wrapper" code="FlatNumberField">
        <GalleryBox>
          <FlatNumberField label="Flat" value="42" onChange={noop} />
        </GalleryBox>
      </GalleryState>
    </>
  );
}

function FieldGallery() {
  return (
    <>
      <GalleryState title="Field set">
        <GalleryBox wide>
          <FieldSet>
            <FieldLegend>New terminal</FieldLegend>
            <FieldDescription>Open a terminal in the current Space.</FieldDescription>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="gallery-field-name">Name</FieldLabel>
                <Input id="gallery-field-name" defaultValue="claude · sigo" />
                <FieldDescription>Shown in the pane header.</FieldDescription>
              </Field>
              <FieldSeparator>or</FieldSeparator>
              <Field orientation="horizontal">
                <Checkbox id="gallery-field-wt" defaultChecked />
                <FieldContent>
                  <FieldLabel htmlFor="gallery-field-wt">Create worktree</FieldLabel>
                  <FieldDescription>Branch off the current checkout.</FieldDescription>
                </FieldContent>
              </Field>
              <Field data-invalid="true">
                <FieldTitle>Branch name</FieldTitle>
                <FieldError>Branch already exists</FieldError>
              </Field>
            </FieldGroup>
          </FieldSet>
        </GalleryBox>
      </GalleryState>
    </>
  );
}

interface GalleryFormValues {
  name: string;
}

function FormGallery() {
  const form = useForm<GalleryFormValues>({ defaultValues: { name: "MacBook Pro" } });
  return (
    <GalleryState title="Field and description">
      <GalleryBox>
        <Form {...form}>
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Computer name</FormLabel>
                <FormControl>
                  <Input {...field} />
                </FormControl>
                <FormDescription>Shown on other devices.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </Form>
      </GalleryBox>
    </GalleryState>
  );
}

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

export const formEntries = {
  calendar: { covers: [Calendar, CalendarDayButton], render: CalendarGallery },
  checkbox: { covers: [Checkbox], render: CheckboxGallery },
  "date-picker": {
    covers: [DatePicker, DateRangePicker, DatePickerFooter, DatePickerShortcuts],
    render: DatePickerGallery,
  },
  "date-picker-open": { covers: [DatePicker], render: DatePickerOpenGallery },
  field: {
    covers: [
      Field,
      FieldContent,
      FieldDescription,
      FieldError,
      FieldGroup,
      FieldLabel,
      FieldLegend,
      FieldSeparator,
      FieldSet,
      FieldTitle,
    ],
    render: FieldGallery,
  },
  "flat-select-open": {
    covers: [FlatSelectContent, FlatSelectTrigger],
    render: FlatSelectOpenGallery,
  },
  form: {
    covers: [Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage],
    render: FormGallery,
  },
  input: { covers: [Input], render: InputGallery },
  "input-group": {
    covers: [
      InputGroup,
      InputGroupAddon,
      InputGroupButton,
      InputGroupInput,
      InputGroupText,
      InputGroupTextarea,
      FlatInputGroup,
    ],
    render: InputGroupGallery,
  },
  "input-otp": {
    covers: [InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot],
    render: InputOTPGallery,
  },
  "native-select": {
    covers: [NativeSelect, NativeSelectOptGroup, NativeSelectOption],
    render: NativeSelectGallery,
  },
  "number-field": {
    covers: [NumberField, FlatNumberField, SuffixDivider],
    render: NumberFieldGallery,
  },
  "radio-group": {
    covers: [RadioGroup, RadioGroupItem, RadioGroupRow],
    render: RadioGroupGallery,
  },
  "ratio-slider": { covers: [RatioSlider], render: RatioSliderGallery },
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
  slider: { covers: [Slider], render: SliderGallery },
  switch: { covers: [Switch], render: SwitchGallery },
  textarea: { covers: [Textarea], render: TextareaGallery },
} satisfies GalleryGroup;
