/**
 * Flat typography wrappers: uniform 400 weight, 12px body text, hierarchy via color.
 *
 * Wraps base components with an extra className layer without modifying the base components themselves.
 * Geometry (height / padding / radius) still comes from the base `size` / `variant`; this layer only sets font-size / line-height / font-weight.
 *
 * For compound components (Tabs / Menu / Dialog / InputGroup / NumberField) where typography lives on subcomponents,
 * outer wrappers target children via `data-slot` descendant selectors with higher specificity than child utilities,
 * avoiding dependence on CSS bundle order.
 */
import type { ComponentProps } from "react";

import { AlertDialogContent } from "./alert-dialog.tsx";
import { Badge } from "./badge.tsx";
import { Button } from "./button.tsx";
import { DialogContent } from "./dialog.tsx";
import { DropdownMenuContent } from "./dropdown-menu.tsx";
import { InputGroup } from "./input-group.tsx";
import { cn } from "./lib/utils.ts";
import { NumberField, type NumberFieldProps } from "./number-field.tsx";
import { SelectContent, SelectTrigger } from "./select.tsx";
import { TabsList } from "./tabs.tsx";
import { ToggleGroup } from "./toggle-group.tsx";

/** Single element: directly override font-size / line-height / font-weight (twMerge overrides matching size-variant utilities). */
const FLAT_TEXT_CLASS = "text-label leading-4 font-normal";

/** Overlay rows (select / dropdown items, labels, sub-triggers): 12 / 16, 2px vertical margin, no bold on selection. */
const FLAT_MENU_CLASS = [
  "[&_[data-slot$=-item]]:my-0.5 [&_[data-slot$=-item]]:text-label [&_[data-slot$=-item]]:leading-4 [&_[data-slot$=-item]]:font-normal",
  "[&_[data-slot$=-item][data-state=checked]]:font-normal [&_[data-slot$=-item][data-selected]]:font-normal",
  "[&_[data-slot$=-label]]:text-label [&_[data-slot$=-sub-trigger]]:text-label [&_[data-slot$=-sub-trigger]]:font-normal",
].join(" ");

/** toggle-group items: 12 / 400, no bold when selected (text variant uses semibold when selected). */
const FLAT_TOGGLE_GROUP_CLASS =
  "[&_[data-slot=toggle-group-item]]:text-label [&_[data-slot=toggle-group-item]]:font-normal [&_[data-slot=toggle-group-item][data-state=on]]:font-normal";

const FLAT_TABS_CLASS =
  "[&_[data-slot=tabs-trigger][data-state]]:text-label [&_[data-slot=tabs-trigger][data-state]]:font-normal";

/** Value uses sans-serif (not monospace); label reverts to 12 / 400. */
const FLAT_NUMBER_FIELD_CLASS =
  "[&_input]:font-sans [&_input]:text-label [&_input]:font-normal [&_[data-slot=field-label]]:text-label [&_[data-slot=field-label]]:font-normal";

const FLAT_INPUT_GROUP_CLASS = [
  "[&_[data-slot=input-group-control]]:text-label [&_[data-slot=input-group-control]]:leading-4",
  "[&_[data-slot=input-group-addon]]:text-label [&_[data-slot=input-group-addon]]:font-normal [&_[data-slot=input-group-addon]_span]:text-label",
  "[&_[data-slot=button]]:text-label [&_[data-slot=button]]:font-normal",
].join(" ");

/** Title 20 / 27 / 400, description 12 / 20; Footer CTA stays at DialogFooter's default 14 / 500. */
const FLAT_DIALOG_CLASS = [
  "[&_[data-slot=dialog-title]]:text-headline [&_[data-slot=dialog-title]]:leading-6.75 [&_[data-slot=dialog-title]]:font-normal",
  "[&_[data-slot=dialog-description]]:text-label [&_[data-slot=dialog-description]]:leading-5",
].join(" ");

const FLAT_ALERT_DIALOG_CLASS = [
  "[&_[data-slot=alert-dialog-title]]:text-headline [&_[data-slot=alert-dialog-title]]:leading-6.75 [&_[data-slot=alert-dialog-title]]:font-normal",
  "[&_[data-slot=alert-dialog-description]]:text-label [&_[data-slot=alert-dialog-description]]:leading-5",
].join(" ");

export function FlatButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button className={cn(FLAT_TEXT_CLASS, className)} {...props} />;
}

export function FlatBadge({ className, ...props }: ComponentProps<typeof Badge>) {
  return <Badge className={cn(FLAT_TEXT_CLASS, className)} {...props} />;
}

export function FlatSelectTrigger({ className, ...props }: ComponentProps<typeof SelectTrigger>) {
  return <SelectTrigger className={cn("text-label font-normal", className)} {...props} />;
}

export function FlatSelectContent({ className, ...props }: ComponentProps<typeof SelectContent>) {
  return <SelectContent className={cn(FLAT_MENU_CLASS, className)} {...props} />;
}

export function FlatDropdownMenuContent({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuContent>) {
  return <DropdownMenuContent className={cn(FLAT_MENU_CLASS, className)} {...props} />;
}

export function FlatTabsList({ className, ...props }: ComponentProps<typeof TabsList>) {
  return <TabsList className={cn(FLAT_TABS_CLASS, className)} {...props} />;
}

export function FlatToggleGroup({ className, ...props }: ComponentProps<typeof ToggleGroup>) {
  return <ToggleGroup className={cn(FLAT_TOGGLE_GROUP_CLASS, className)} {...props} />;
}

export function FlatNumberField({ className, ...props }: NumberFieldProps) {
  return <NumberField className={cn(FLAT_NUMBER_FIELD_CLASS, className)} {...props} />;
}

export function FlatInputGroup({ className, ...props }: ComponentProps<typeof InputGroup>) {
  return <InputGroup className={cn(FLAT_INPUT_GROUP_CLASS, className)} {...props} />;
}

export function FlatDialogContent({ className, ...props }: ComponentProps<typeof DialogContent>) {
  return <DialogContent className={cn(FLAT_DIALOG_CLASS, className)} {...props} />;
}

export function FlatAlertDialogContent({
  className,
  ...props
}: ComponentProps<typeof AlertDialogContent>) {
  return <AlertDialogContent className={cn(FLAT_ALERT_DIALOG_CLASS, className)} {...props} />;
}
