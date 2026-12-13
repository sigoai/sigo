import { useState } from "react";

import {
  Checkbox,
  RadioGroup,
  RadioGroupItem,
  RadioGroupRow,
  RatioSlider,
  Slider,
  Switch,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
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

export const formToggleEntries = {
  checkbox: { covers: [Checkbox], render: CheckboxGallery },
  "radio-group": {
    covers: [RadioGroup, RadioGroupItem, RadioGroupRow],
    render: RadioGroupGallery,
  },
  "ratio-slider": { covers: [RatioSlider], render: RatioSliderGallery },
  slider: { covers: [Slider], render: SliderGallery },
  switch: { covers: [Switch], render: SwitchGallery },
} satisfies GalleryGroup;
