import { SearchIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";

import {
  Checkbox,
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
  SuffixDivider,
  Textarea,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryBox, GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;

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

export const formInputEntries = {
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
  textarea: { covers: [Textarea], render: TextareaGallery },
} satisfies GalleryGroup;
