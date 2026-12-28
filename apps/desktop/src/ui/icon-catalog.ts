import type { ImageAsset } from "nsh";

import alertCircleSvg from "./assets/icons/alert-circle.svg";
import alertTriangleSvg from "./assets/icons/alert-triangle.svg";
import arrowDownToLineSvg from "./assets/icons/arrow-down-to-line.svg";
import arrowDownSvg from "./assets/icons/arrow-down.svg";
import arrowLeftRightSvg from "./assets/icons/arrow-left-right.svg";
import arrowLeftToLineSvg from "./assets/icons/arrow-left-to-line.svg";
import arrowLeftSvg from "./assets/icons/arrow-left.svg";
import arrowRightToLineSvg from "./assets/icons/arrow-right-to-line.svg";
import arrowRightSvg from "./assets/icons/arrow-right.svg";
import arrowUpToLineSvg from "./assets/icons/arrow-up-to-line.svg";
import arrowUpSvg from "./assets/icons/arrow-up.svg";
import bellOffSvg from "./assets/icons/bell-off.svg";
import bellSvg from "./assets/icons/bell.svg";
import bookOpenSvg from "./assets/icons/book-open.svg";
import botSvg from "./assets/icons/bot.svg";
import checkCircle2Svg from "./assets/icons/check-circle-2.svg";
import checkSvg from "./assets/icons/check.svg";
import chevronDownSvg from "./assets/icons/chevron-down.svg";
import chevronLeftSvg from "./assets/icons/chevron-left.svg";
import chevronRightSvg from "./assets/icons/chevron-right.svg";
import chevronUpSvg from "./assets/icons/chevron-up.svg";
import chevronsDownSvg from "./assets/icons/chevrons-down.svg";
import chevronsUpDownSvg from "./assets/icons/chevrons-up-down.svg";
import chevronsUpSvg from "./assets/icons/chevrons-up.svg";
import circleXSvg from "./assets/icons/circle-x.svg";
import clockSvg from "./assets/icons/clock.svg";
import cloudSvg from "./assets/icons/cloud.svg";
import columns2Svg from "./assets/icons/columns-2.svg";
import commandSvg from "./assets/icons/command.svg";
import copySvg from "./assets/icons/copy.svg";
import cornerDownLeftSvg from "./assets/icons/corner-down-left.svg";
import externalLinkSvg from "./assets/icons/external-link.svg";
import eyeOffSvg from "./assets/icons/eye-off.svg";
import eyeSvg from "./assets/icons/eye.svg";
import fileCodeSvg from "./assets/icons/file-code.svg";
import fileSvg from "./assets/icons/file.svg";
import filterSvg from "./assets/icons/filter.svg";
import folderOpenSvg from "./assets/icons/folder-open.svg";
import folderSvg from "./assets/icons/folder.svg";
import gitBranchSvg from "./assets/icons/git-branch.svg";
import globeSvg from "./assets/icons/globe.svg";
import gripHorizontalSvg from "./assets/icons/grip-horizontal.svg";
import gripVerticalSvg from "./assets/icons/grip-vertical.svg";
import gripSvg from "./assets/icons/grip.svg";
import homeSvg from "./assets/icons/home.svg";
import imageSvg from "./assets/icons/image.svg";
import inboxSvg from "./assets/icons/inbox.svg";
import infoSvg from "./assets/icons/info.svg";
import keySvg from "./assets/icons/key.svg";
import keyboardSvg from "./assets/icons/keyboard.svg";
import laptopSvg from "./assets/icons/laptop.svg";
import layersSvg from "./assets/icons/layers.svg";
import listChecksSvg from "./assets/icons/list-checks.svg";
import listFilterSvg from "./assets/icons/list-filter.svg";
import loader2Svg from "./assets/icons/loader-2.svg";
import logOutSvg from "./assets/icons/log-out.svg";
import maximize2Svg from "./assets/icons/maximize-2.svg";
import messageCircleSvg from "./assets/icons/message-circle.svg";
import miniSvg from "./assets/icons/mini.svg";
import minimize2Svg from "./assets/icons/minimize-2.svg";
import monitorSvg from "./assets/icons/monitor.svg";
import moonSvg from "./assets/icons/moon.svg";
import moreHorizontalSvg from "./assets/icons/more-horizontal.svg";
import navAccountSvg from "./assets/icons/nav-account.svg";
import navBotsSvg from "./assets/icons/nav-bots.svg";
import navSettingsSvg from "./assets/icons/nav-settings.svg";
import navTerminalsSvg from "./assets/icons/nav-terminals.svg";
import navWorkspacesSvg from "./assets/icons/nav-workspaces.svg";
import pageSvg from "./assets/icons/page.svg";
import panelLeftSvg from "./assets/icons/panel-left.svg";
import paperclipSvg from "./assets/icons/paperclip.svg";
import pencilSvg from "./assets/icons/pencil.svg";
import pinOffSvg from "./assets/icons/pin-off.svg";
import pinSvg from "./assets/icons/pin.svg";
import playSvg from "./assets/icons/play.svg";
import plugSvg from "./assets/icons/plug.svg";
import plusSvg from "./assets/icons/plus.svg";
import refreshCwSvg from "./assets/icons/refresh-cw.svg";
import rotateCcwSvg from "./assets/icons/rotate-ccw.svg";
import rows2Svg from "./assets/icons/rows-2.svg";
import searchSvg from "./assets/icons/search.svg";
import sendSvg from "./assets/icons/send.svg";
import serverSvg from "./assets/icons/server.svg";
import settingsSvg from "./assets/icons/settings.svg";
import shieldSvg from "./assets/icons/shield.svg";
import slidersHorizontalSvg from "./assets/icons/sliders-horizontal.svg";
import smartphoneSvg from "./assets/icons/smartphone.svg";
import sparklesSvg from "./assets/icons/sparkles.svg";
import squareSvg from "./assets/icons/square.svg";
import starSvg from "./assets/icons/star.svg";
import statesSvg from "./assets/icons/states.svg";
import sunSvg from "./assets/icons/sun.svg";
import targetSvg from "./assets/icons/target.svg";
import terminalActiveSvg from "./assets/icons/terminal-active.svg";
import terminalSvg from "./assets/icons/terminal.svg";
import trash2Svg from "./assets/icons/trash-2.svg";
import userCircleSvg from "./assets/icons/user-circle.svg";
import userPlusSvg from "./assets/icons/user-plus.svg";
import userSvg from "./assets/icons/user.svg";
import xThinSvg from "./assets/icons/x-thin.svg";
import xSvg from "./assets/icons/x.svg";
import zoomInSvg from "./assets/icons/zoom-in.svg";
import zoomOutSvg from "./assets/icons/zoom-out.svg";

/**
 * In-repo Lucide vector icon catalog bundled as NSH `ImageAsset` values.
 * Every SVG is monochrome (`#000000`) so `<Image>` `tint-*` classes and `Menu.popup`
 * template icons recolor natively across light and dark appearances without JS.
 */
export const ICON_ASSETS = {
  "alert-circle": alertCircleSvg,
  "alert-triangle": alertTriangleSvg,
  "arrow-down": arrowDownSvg,
  "arrow-down-to-line": arrowDownToLineSvg,
  "arrow-left": arrowLeftSvg,
  "arrow-left-to-line": arrowLeftToLineSvg,
  "arrow-right-to-line": arrowRightToLineSvg,
  "arrow-up-to-line": arrowUpToLineSvg,
  "arrow-left-right": arrowLeftRightSvg,
  "arrow-right": arrowRightSvg,
  "arrow-up": arrowUpSvg,
  bell: bellSvg,
  "bell-off": bellOffSvg,
  "book-open": bookOpenSvg,
  bot: botSvg,
  check: checkSvg,
  "check-circle-2": checkCircle2Svg,
  "chevron-down": chevronDownSvg,
  "chevron-left": chevronLeftSvg,
  "chevron-right": chevronRightSvg,
  "chevron-up": chevronUpSvg,
  "chevrons-down": chevronsDownSvg,
  "chevrons-up": chevronsUpSvg,
  "chevrons-up-down": chevronsUpDownSvg,
  "circle-x": circleXSvg,
  clock: clockSvg,
  cloud: cloudSvg,
  "columns-2": columns2Svg,
  command: commandSvg,
  copy: copySvg,
  "corner-down-left": cornerDownLeftSvg,
  "external-link": externalLinkSvg,
  eye: eyeSvg,
  "eye-off": eyeOffSvg,
  file: fileSvg,
  "file-code": fileCodeSvg,
  filter: filterSvg,
  folder: folderSvg,
  "folder-open": folderOpenSvg,
  "git-branch": gitBranchSvg,
  globe: globeSvg,
  grip: gripSvg,
  "grip-horizontal": gripHorizontalSvg,
  "grip-vertical": gripVerticalSvg,
  home: homeSvg,
  image: imageSvg,
  inbox: inboxSvg,
  info: infoSvg,
  key: keySvg,
  keyboard: keyboardSvg,
  laptop: laptopSvg,
  layers: layersSvg,
  "list-checks": listChecksSvg,
  "list-filter": listFilterSvg,
  "loader-2": loader2Svg,
  "log-out": logOutSvg,
  "maximize-2": maximize2Svg,
  "message-circle": messageCircleSvg,
  mini: miniSvg,
  "minimize-2": minimize2Svg,
  monitor: monitorSvg,
  moon: moonSvg,
  "more-horizontal": moreHorizontalSvg,
  "nav-account": navAccountSvg,
  "nav-bots": navBotsSvg,
  "nav-settings": navSettingsSvg,
  "nav-terminals": navTerminalsSvg,
  "nav-workspaces": navWorkspacesSvg,
  page: pageSvg,
  "panel-left": panelLeftSvg,
  paperclip: paperclipSvg,
  pencil: pencilSvg,
  pin: pinSvg,
  "pin-off": pinOffSvg,
  play: playSvg,
  plug: plugSvg,
  plus: plusSvg,
  "refresh-cw": refreshCwSvg,
  "rotate-ccw": rotateCcwSvg,
  "rows-2": rows2Svg,
  search: searchSvg,
  send: sendSvg,
  server: serverSvg,
  settings: settingsSvg,
  shield: shieldSvg,
  "sliders-horizontal": slidersHorizontalSvg,
  smartphone: smartphoneSvg,
  sparkles: sparklesSvg,
  square: squareSvg,
  star: starSvg,
  states: statesSvg,
  sun: sunSvg,
  target: targetSvg,
  terminal: terminalSvg,
  "terminal-active": terminalActiveSvg,
  "trash-2": trash2Svg,
  user: userSvg,
  "user-circle": userCircleSvg,
  "user-plus": userPlusSvg,
  x: xSvg,
  "x-thin": xThinSvg,
  "zoom-in": zoomInSvg,
  "zoom-out": zoomOutSvg,
} as const satisfies Readonly<Record<string, ImageAsset>>;

export type IconName = keyof typeof ICON_ASSETS;

export function getIconAsset(name: IconName): ImageAsset {
  return ICON_ASSETS[name];
}
