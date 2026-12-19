import type { JSX } from "./index.d.ts";

export interface WindowProps {
  id: string;
  title?: string;
  children?: JSX.Children | (() => JSX.Element);
}

export function Window(props: WindowProps): JSX.Element;

export type MenuRole =
  | "about"
  | "hide"
  | "hideOthers"
  | "showAll"
  | "quit"
  | "undo"
  | "redo"
  | "cut"
  | "copy"
  | "paste"
  | "selectAll"
  | "minimize"
  | "zoom"
  | "toggleFullScreen"
  | "close";

export type MenuItem =
  | { readonly type: "separator" }
  | {
      readonly label?: string;
      readonly role?: MenuRole;
      readonly shortcut?: string;
      readonly when?: "always" | "auto" | "notEditing";
      readonly disabled?: boolean;
      readonly checked?: boolean;
      readonly onSelect?: () => void;
      readonly submenu?: readonly (MenuItem | null | undefined | false)[];
    };

export interface MenuModule {
  setApplicationMenu(items: readonly (MenuItem | null | undefined | false)[] | null): void;
  perform(role: MenuRole): void;
}

export declare const Menu: MenuModule;
