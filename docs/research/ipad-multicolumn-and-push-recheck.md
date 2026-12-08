# iPad 多栏适配与推送调研复核：调研

调研日期：2026-11-26。只用一手来源：Apple Developer 文档（经 `developer.apple.com/tutorials/data/...` 的 JSON / Markdown 读取）、Technote、WWDC 视频页、Human Interface Guidelines、Apple 支持文章（iPad 使用手册）、App Store Review Guidelines 与 App Store Connect 帮助；Expo 官方文档（`expo/expo` 仓库 `docs/pages`）与 `expo/expo` 源码（`main` 分支，提交 `cdb4c90`，2026-11-25；npm 已发布包 `expo-router` 58.0.32、`expo-notifications` 58.1.9、`expo-widgets` 58.0.29、`@expo/ui` 58.0.29）；`software-mansion/react-native-screens` 源码（`main` 提交 `1b8f2fd`，2026-11-25；npm `latest` 4.30.1、`next` 5.0.0-beta.2）；本仓库安装的 `react-native` 0.88.1 与 `expo-libghostty` 0.8.1 源码；Android Developers。

背景：设计稿 [IPadSplit](../design/IPadSplit.dc.html) 是 iPad 双栏：左侧栏 Inbox 在上、Projects 停靠底部（各自可折叠滚动，Projects 最多占 45%），顶部「跳转到终端或 Project」搜索；右侧终端详情，底部按键栏（esc ctrl tab ↑ ↓ ⏎）和回复输入。设计决策见 [设计稿 README](../design/README.md)。

**与任务预设不符的一处**：`apps/mobile` **没有使用 expo-router**，也没有 `react-native-screens` 或 `@react-navigation/*` 依赖。入口是 `index.js` 里 `registerRootComponent(Sigo)`，导航由 `src/sigo.tsx` 和 `src/home-tabs.tsx` 自管（见 `apps/mobile/package.json`）。所以下文的 expo-router 方案都意味着**新引入**路由库。版本：`expo` ~58.0.26，`react-native` 0.88.1，`@expo/ui` ~58.0.29，`expo-notifications` ~58.1.9。`app.json` 没有 `ios.supportsTablet`，`orientation: "default"`。本地 CNG 生成的 `ios/`（已 gitignore）里 `TARGETED_DEVICE_FAMILY = 1`，`UIRequiresFullScreen = false`，已使用 `SceneDelegate`，`UIApplicationSupportsMultipleScenes = false`。

## 结论摘要

- **`ios.supportsTablet: true` 在 prebuild 时做三件事**：把 `TARGETED_DEVICE_FAMILY` 设为 `"1,2"`；把 `UISupportedInterfaceOrientations~ipad` 补齐四个方向；写入 `UIRequiresFullScreen`（取 `ios.requireFullScreen`，默认 `false`）。不需要手写 Info.plist。置信度：高（源码核实）。
- **`UIRequiresFullScreen` 不应设。** iPadOS 26 起已弃用。从 iOS / iPadOS 27 起（用 iOS 27 SDK 构建时），它不再让 App 退出缩放，只把缩放改成「离散缩放」。Apple 要求 App 支持所有方向、提供 launch screen，并去掉这个 key。置信度：高。
- **scene 生命周期即将强制，多窗口仍是可选。** WWDC25 282 说 iOS 26 之后的下一个大版本，用最新 SDK 构建必须采用 UIScene 生命周期；多 scene 只是鼓励。Expo 生成的工程已用 `SceneDelegate`。置信度：高。
- **iPadOS 26 起，窗口化取代了旧的 Split View / Slide Over 体系。** 系统提供「全屏 App」和「窗口化 App」两种用法：窗口可自由缩放，也可以两窗并排、分隔条可拖。Slide Over 在 iPadOS 26.2 以「单个浮动窗口」的形式回归。Stage Manager 在 Apple 本次读到的页面里没有出现（未证实是否仍作为独立模式）。App 无法控制多任务布局，也收不到用户选了哪种布局的通知。置信度：中高。
- **Apple 不公布窗口最小尺寸，也不公布 size class 的切换点。** 官方建议是：按 size class 和视图可用尺寸做布局，不按设备和方向做判断。`UISplitViewController` 在水平 compact 时折叠成单栏。可以用 `UISceneSizeRestrictions.minimumSize` 表达「偏好的」最小尺寸（官方示例为 500 pt），但这不是保证。另外，iOS 27 上即使是只支持 iPhone 的 App，在 iPad 上也可以自由缩放。置信度：高（「未公布」指本次读到的一手页面里都没有数值）。
- **RN/Expo 侧栏加详情有三条路，各有限制。** ① `expo-router/unstable-split-view`：封装原生 `UISplitViewController`，文档标为 **alpha、仅 iOS、不适合生产**，依赖 `react-native-screens` 的 gamma `Split`（4.x 在 `/experimental`，需 `RNS_GAMMA_ENABLED`）。② `@expo/ui` 的 SwiftUI `NavigationSplitView`：Sigo 已安装，但列内容是 SwiftUI 树；能否放入 RN 终端视图未证实。③ 纯 JS 自绘双栏：用 `useWindowDimensions` 切换，是成熟路径，但折叠与侧栏手势都要自己实现。`NativeTabs` 的 `sidebarAdaptable` / `preferredPlacement` 管的是「标签栏变侧栏」，不提供详情列。置信度：高（源码核实）。
- **硬件键盘：终端视图已原生支持，RN 层基本做不到。** `expo-libghostty` 的 `UITerminalView` 重写了 `pressesBegan/Ended`，焦点在终端时能直接收硬件按键（含修饰键）。RN 0.88 的 `View.onKeyDown/onKeyUp` 受 `enableKeyEvents` 标志控制（默认 `false`），原生实现只在 Android 侧找到。RN 和 Expo 都没有官方的 `UIKeyCommand` 或菜单栏（⌘ 快捷键）方案，要自写原生模块。置信度：高（源码核实；iOS 无实现属 grep 结论）。
- **指针 hover**：RN Fabric iOS 用 `UIHoverGestureRecognizer` 产生 pointer 事件。`Pressable` 的 `onHoverIn` 走 W3C pointer 事件，但对应标志 `shouldPressibilityUseW3CPointerEventsForHover` 默认 `false`，iOS 上开箱是否触发**未证实**。RN 核心没有接入 `UIPointerInteraction` 的系统高亮效果。置信度：中。
- **App Store**：支持 iPad 时至少要一张 13 英寸 iPad 截图（2064×2752 或 2048×2732 等），其他尺寸由它缩放。截图要展示 App 实际使用（2.3.3）。2.4.1 现行原文为「iPhone apps should run on iPad whenever possible」。iOS / iPadOS 27 起提交必须有 launch screen（Expo 已生成 `SplashScreen` storyboard）。置信度：高。
- **推送复核：Expo 侧无实质变化，Apple 与 Android 侧也无变化**，只补一条新事实：Apple 文档现写明 Live Activities「available on iPhone, iPad, and the Mac」。`expo-notifications` Android 仍丢弃 `isAuthenticationRequired`；`expo-widgets` 的 Live Activity 按钮仍未设置 `authenticationPolicy`；Expo 仍不支持 Android Live Updates。置信度：高。

---

## 1. Expo 开启平板支持与 Info.plist

### `ios.supportsTablet` 的实际效果（源码）

- 文档：“Whether your standalone iOS app supports tablet screen sizes. Defaults to `false`.”；`ios.requireFullScreen`：“does not support Slide Over and Split View on iPad … Defaults to `false`”；`orientation` 取值 `default` / `portrait` / `landscape`，默认不锁定（[Expo app config](https://docs.expo.dev/versions/latest/config/app/)）。
- `DeviceFamily.ts`：`supportsTablet` 为真时，`TARGETED_DEVICE_FAMILY = "1,2"`；`isTabletOnly` 为真时设为 `"2"`；否则设为 `"1"`（[DeviceFamily.ts](https://github.com/expo/expo/blob/main/packages/@expo/config-plugins/src/ios/DeviceFamily.ts)）。
- `RequiresFullScreen.ts`：开启平板且 `requireFullScreen` 不为真时，把 `UISupportedInterfaceOrientations~ipad` 合并成四个方向，并写 `UIRequiresFullScreen: false`。已有值缺方向时会被覆盖，同时打出警告：“as of iOS 27 supported orientations are a preference that resizable windows ignore, so define these for App Store validation rather than as a way to control layout.”（[RequiresFullScreen.ts](https://github.com/expo/expo/blob/main/packages/@expo/config-plugins/src/ios/RequiresFullScreen.ts)）。
- `Orientation.ts`：`orientation: "default"` 时，`UISupportedInterfaceOrientations` 为四个方向（[Orientation.ts](https://github.com/expo/expo/blob/main/packages/@expo/config-plugins/src/ios/Orientation.ts)）。Sigo 现状正是如此。

### `UIRequiresFullScreen`：不要设

- 弃用于 iOS / iPadOS 26.0。原文：“Opting out of iPad multitasking and dynamic resizing is deprecated. Use a combination of `UISceneSizeRestrictions` and `UIViewController.prefersInterfaceOrientationLocked` …”。设为 true 时，在窗口化的 iPadOS 26 上系统会“Scales the presentation when the user resizes the window, rather than changing the scene size”（[UIRequiresFullScreen](https://developer.apple.com/documentation/bundleresources/information-property-list/uirequiresfullscreen)）。
- TN3192（修订于 2026-10-09）：“Starting in iOS 27 and iPadOS 27, `UIRequiresFullScreen` no longer opts your app out of resizing on either platform. Instead, the system resizes your app’s scene discretely.” 该行为只在用 iOS 27 SDK 构建时生效。支持可缩放 scene 的三个条件：提供 launch screen（“Starting in iOS 27 and iPadOS 27, a launch screen is required for App Store submission”）、支持所有方向、不含 `UIRequiresFullScreen`（[TN3192](https://developer.apple.com/documentation/technotes/tn3192-migrating-your-app-from-the-deprecated-uirequiresfullscreen-key)）。
- WWDC26 278「Modernize your UIKit app」：“an iPhone-only app running on iPad will be fully resizable like any other iPad app”，它仍按 phone idiom 运行；“In iOS 27, an app's supported interface orientation is a preference … It will be ignored when your app is running in a resizable environment.”（[WWDC26 278](https://developer.apple.com/videos/play/wwdc2026/278/)）。这条行为是否以 iOS 27 SDK 构建为前提，页面没有写明，**未证实**。

### Scene 与多窗口

- WWDC25 282：“adopting UIScene life cycle will soon be mandatory. In the next major release following iOS 26, UIScene life cycle will be required when building with the latest SDK.” “While supporting multiple scenes is encouraged, only the adoption of scene life cycle is required.”（[WWDC25 282](https://developer.apple.com/videos/play/wwdc2025/282/)）。
- 本仓库生成的 Info.plist 已有 `UIApplicationSceneManifest`，带 `SceneDelegate`，`UIApplicationSupportsMultipleScenes = false`，满足「scene 生命周期」要求。多窗口（同时开两个 Sigo 窗口）需要把它设为 `true`，并让 RN 多 root 正常工作；Expo 是否支持多 scene **未证实**（本次未找到 Expo 文档说明）。
- WWDC25 208 建议文档型 App “create a new window for each document”（[WWDC25 208](https://developer.apple.com/videos/play/wwdc2025/208/)）。这只是建议，不是要求。

## 2. iPadOS 窗口系统、尺寸与 size class

### 多任务形态（iPadOS 26 起）

- HIG Multitasking（2025-06-09 更新）：“People can use iPad with either full-screen or windowed apps … When using windowed apps, app windows are resizable … The system provides window controls for common tiling configurations, entering full screen, minimizing, and closing windows.” 以及 “Apps don't control multitasking configurations or receive any indication of the ones that people choose.”（[HIG Multitasking](https://developer.apple.com/design/human-interface-guidelines/multitasking)）。
- Apple 支持文章「Multitask on iPad」（2026-09-14 发布）：在「设置 > 多任务与手势 > 窗口化 App」开启；全屏 App 可以把另一 App 拖到左右边缘并排，拖动中间分隔条调整宽度；“In iPadOS 26.2 or later, you can set one window as a Slide Over window to stay open on top of other windows.”（[Multitask on iPad](https://support.apple.com/en-us/125309)）。该页面没有提到 Stage Manager。它在 iPadOS 26 中是否仍作为独立模式，本次一手来源**未证实**（只有媒体报道）。旧的 Split View 固定比例分屏是否完全移除，一手来源也没有明确表述，**未证实**。
- `UIRequiresFullScreen` 文档对比了两代行为：“iPadOS 26 and later (on iPads supporting Windowed Apps), or iPadOS 16 and later (on iPads supporting Stage Manager)”与“iPadOS 18 and earlier (with Split View & Slide Over enabled)”（[UIRequiresFullScreen](https://developer.apple.com/documentation/bundleresources/information-property-list/uirequiresfullscreen)）。可见旧 Split View / Slide Over 属于 iPadOS 18 及以前，新系统以窗口化为主。

### 窗口尺寸、最小宽度、size class

- **最小窗口尺寸**：HIG Multitasking、HIG Layout、WWDC25 208/282、WWDC26 278、支持文章都**没有给出数值**，未证实。
- **App 能表达的偏好**：`windowScene.sizeRestrictions?.minimumSize.width = 500.0`，原文是“express a preferred minimum size of your scene's content”，且“does not prohibit other resizing behavior like rotation”（[TN3192](https://developer.apple.com/documentation/technotes/tn3192-migrating-your-app-from-the-deprecated-uirequiresfullscreen-key)、[WWDC25 282](https://developer.apple.com/videos/play/wwdc2025/282/)）。在 RN/Expo 里设置它要写原生代码（SceneDelegate 或 config plugin），本次未找到 Expo 现成配置。
- **size class**：HIG Layout 写明 iOS / iPadOS App 可以处于任意 size class 组合；要求“Determine layout based on size classes, not device type or orientation”和“Keep functionality the same as size classes change”。iPad 各机型的点尺寸表在本次读取的 HIG Layout 页里**没有**（[HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)）。窗口宽度在多少点时从 regular 变为 compact，Apple **未公布**，未证实。
- **官方推荐的判断依据**：WWDC26 278 说“Use size classes instead to handle sizing constraints, such as collapsing menus … If you need finer control, use the surrounding view's size”，并要求停止用 idiom 和方向做布局判断。WWDC25 208 说“When the navigation is adaptive, your app can reflow to any width”，还提到“Resizing an app should not permanently alter its layout”（非破坏式切换）。
- **系统双栏的折叠规则**：`UISplitViewController` 的折叠和展开“occur when the interface’s size class toggles between horizontally regular and horizontally compact”，并且“can’t display its child view controllers side-by-side in a horizontally compact environment”。各列宽度默认 `automaticDimension`，文档未给数值（[UISplitViewController](https://developer.apple.com/documentation/uikit/uisplitviewcontroller)）。WWDC25 282 补充：“UISplitViewController provides a default minimum, maximum, and preferred width for each column … Be careful not to require a width that limits the number of columns”，示例 primary 列 min 200 / max 400 pt，只作示例。另有新 trait `splitViewControllerLayoutEnvironment`（expanded / collapsed）。

**据此可作为断点依据的事实**（只列事实，不拍板）：

1. Apple 原生的双栏切换依据是**水平 size class**，不是像素阈值。
2. RN 拿不到 size class，只能拿 `useWindowDimensions()` 的点宽度。用宽度阈值近似 size class 时，Apple 没有给可对照的数值。
3. 可以测的量：在 iPadOS 26 窗口化模式下，于各机型实测最窄窗口宽度和 regular/compact 交界（本次未实测）。
4. 设计约束：Projects 最多占侧栏高度 45%，这是纵向约束，与宽度断点无关；双栏的最小宽度由「侧栏最小宽 + 终端可用列数」决定，属于产品取舍。

## 3. RN / Expo 实现侧栏 + 详情的路径

### A. `expo-router/unstable-split-view`（原生 `UISplitViewController`）

- 文档：“SplitView is an alpha API available on **iOS only** in **Expo SDK 55** and later. The API is subject to breaking changes and is not ready for production usage yet.” iPhone 上自动折叠为单列，用 `topColumnForCollapsing` 选择显示哪一列。已知限制：不能嵌套；“cannot be used inside another navigator (except for `Slot`). It must be used at the root layout level”；“Header cannot be customized yet”（[Router Split View 文档源](https://github.com/expo/expo/blob/main/docs/pages/versions/unversioned/sdk/router/split-view.mdx)）。
- 源码：非 iOS 平台退化为 `Slot`。最多两个 `SplitView.Column` 加一个 `SplitView.Content`，另有 `Inspector`。列数不能动态变化（“number of columns cannot be changed dynamically”）（[split-view.tsx](https://github.com/expo/expo/blob/main/packages/expo-router/src/split-view/split-view.tsx)）。
- 历程：SDK 55 beta 加入（#39563），去掉 `unstable_splitView` 开关、默认启用（#42128）。58.0.26 修复了在 react-native-screens 5 下的崩溃，并支持 `Split.Stack` / `Split.HeaderConfig`（#52018）（[expo-router CHANGELOG](https://github.com/expo/expo/blob/main/packages/expo-router/CHANGELOG.md)）。`expo-router` 的 peer 依赖为 `react-native-screens: ^4.30.1 || ^5.0.0-beta.1`。
- 底层是 `react-native-screens` 的 `Split.Host` / `Split.Column`。4.30.1 版从 `react-native-screens/experimental` 导出，文件头注明“ALL SYMBOLS EXPOSED FROM THIS MODULE ARE EXPERIMENTAL”，iOS 源码只有在 `RNS_GAMMA_ENABLED=1` 时才编入（`RNScreens.podspec`；expo-router 的 config plugin 会自动写入这个环境变量）。`main` 分支（将来的 5.x）改为从主入口导出 `Split`。Android 实现只有一行警告“Split component is supported only for iOS”。原生侧封装 `UISplitViewController`，props 包括 `preferredDisplayMode`、`preferredSplitBehavior`、各列 min/max/preferred 宽度、`onCollapse` / `onExpand`、`topColumnForCollapsing`（[SplitHost.types.ts](https://github.com/software-mansion/react-native-screens/blob/main/src/components/split/SplitHost.types.ts)、[SplitHost.android.tsx](https://github.com/software-mansion/react-native-screens/blob/main/src/components/split/SplitHost.android.tsx)、[4.30.1 experimental/index.ts](https://github.com/software-mansion/react-native-screens/blob/4.30.1/src/experimental/index.ts)）。README 已知问题列出一条 SplitView 模糊背景 bug（#3327）。
- 成熟度：低（alpha 加 experimental，仅 iOS）。对 Sigo 来说要引入 expo-router 和 react-native-screens，并把现有自管导航整体迁过去。

### B. `expo-router` 的 `NativeTabs` 侧栏

- `sidebarAdaptable`：“the tab bar can turn into a sidebar. The sidebar shows only on iPad, and on iOS 27 and later on larger iPhone models in landscape orientation.”（iOS 18+）。`preferredPlacement: 'automatic' | 'sidebar' | 'tabBar'`（iOS 27+，需 Xcode 27），对应 `UITabBarController.sidebar.preferredPlacement`（npm `expo-router@58.0.32` 的 `build/native-tabs/types.d.ts`；[native-tabs 文档源](https://github.com/expo/expo/blob/main/docs/pages/router/advanced/native-tabs.mdx)）。
- 这是「标签在侧栏中列出」，每个 tab 仍是整页，**不提供** Inbox 列表加终端详情的并列。与设计稿「Inbox / Projects 两段同屏 + 右侧详情」不对应。

### C. `expo-router/drawer` 常驻侧栏

- expo-router 内置的 drawer 类型里有 `permanent`：“A permanent drawer is shown as a sidebar”（[drawer/types.tsx](https://github.com/expo/expo/blob/main/packages/expo-router/src/react-navigation/drawer/types.tsx)）。它是 JS 实现，跨平台；侧栏内容由 `drawerContent` 自定义。成熟度高（沿用 React Navigation drawer），但同样要引入 expo-router。

### D. `@expo/ui` 的 SwiftUI `NavigationSplitView`

- Sigo 已安装 `@expo/ui@58.0.29`，其中包含 `NavigationSplitView`（两列或三列，“The columns collapse into one when there is not enough room”；iPhone 上只显示 sidebar，iOS 17+ 可设 `preferredCompactColumn`）（[NavigationSplitView 文档源](https://github.com/expo/expo/blob/main/docs/pages/versions/unversioned/sdk/ui/swift-ui/navigationsplitview.mdx)）。
- 列内容是 `@expo/ui/swift-ui` 组件树。包内有 `RNHostView` 可以嵌 RN 视图，但能否把 RN 终端视图（`expo-libghostty`）和 RN 列表放进列中，并保持输入焦点与键盘正常，**未证实**。文档没有标 alpha，但这种用法没有官方示例。

### E. 纯 JS 自绘双栏

- 用 `useWindowDimensions()` 加 flex 双栏，按宽度切换「单栏导航 / 双栏并列」。完全由 Sigo 控制，与现有自管导航和 NativeWind 一致，Android 平板也能复用。代价：没有系统侧栏外观（Liquid Glass 侧栏、显示模式按钮、边缘手势），折叠与展开的状态保持（非破坏式切换）要自己实现。成熟度：最高（RN 基础能力），没有额外依赖。

## 4. 硬件键盘与指针

### 硬件键盘

- **终端视图**：`expo-libghostty` 0.8.1 的 `UITerminalView+Keyboard.swift` 重写了 `pressesBegan(_:with:)` / `pressesEnded`，把 `UIPress.key`（含 `modifierFlags`）交给 ghostty 处理。终端成为 first responder 时，硬件键盘的字符、方向键、ctrl / alt 组合都在原生层直达（本仓库 `node_modules/expo-libghostty/ios/vendor/GhosttyTerminal/Platform/UIKit/`）。实际 ⌘ 组合是否被系统或菜单先拦截，**未实测**。
- **RN 核心**：0.88.1 的 `ViewPropTypes` 已声明 `onKeyDown` / `onKeyUp`（`KeyEvent` 带 `key`、`code`、`altKey`、`ctrlKey` 等），但它受 `ReactNativeFeatureFlags.enableKeyEvents` 控制，默认 `false`（“Enables key up/down/press events to be sent to JS from components”）。原生实现只在 Android 找到（`ReactAndroid/.../events/KeyDownEvent.kt`、`BaseViewManager` 注册 `topKeyDown`）。iOS 侧 `React/` 内的 `pressesBegan` / `UIKeyCommand` 只见于开发菜单（`RCTKeyCommands`、`RCTDevMenu`）。结论：iOS 上 RN 不能开箱收到硬件按键（grep 结论）。`TextInput.onKeyPress` 是软键盘输入回调，对硬件特殊键的覆盖范围**未证实**。
- **⌘ 快捷键 / 菜单栏**：WWDC25 208 说 iPadOS 26 起“every app on iPad is getting its own menu bar”，建议为常用操作和切换 tab 设置快捷键，并“Avoid hiding menus and menu items”（[WWDC25 208](https://developer.apple.com/videos/play/wwdc2025/208/)）。实现方式是 UIKit 的 `UIKeyCommand` / `buildMenu(with:)`。在 `expo/expo` 仓库检索 `UIKeyCommand`，只命中 Expo Go 和 dev-menu 内部代码；`docs` 里没有硬件键盘指南。**Expo 没有官方的快捷键或菜单栏方案**，需要自写 Expo Module（在 AppDelegate / SceneDelegate 或根 VC 上注册 `keyCommands`，再把事件发给 JS）。社区库（如 `react-native-keyevent` 一类）超出本次一手来源范围，未评估。

### 指针 hover

- RN Fabric iOS 的 `RCTSurfacePointerHandler.mm` 注册了 `UIHoverGestureRecognizer`（鼠标与笔），产生 `onPointerEnter/Leave/Move` 等 W3C pointer 事件。
- `Pressable` 的 `onHoverIn/onHoverOut` 只有在 `shouldPressibilityUseW3CPointerEventsForHover()` 为真时才映射到 pointer 事件，该标志默认 `false`（`Pressability.js`、`ReactNativeFeatureFlagsDefaults.h`）。所以在 iPad 上 `Pressable` 的 hover 开箱是否触发**未证实**；直接用 `View.onPointerEnter` 理论上可行，但未实测。
- RN 核心没有接入 `UIPointerInteraction`（系统指针高亮与形变）。WWDC25 208 说 iPadOS 26 的新指针“will no longer magnetize or rubber band to any target”，悬停高亮是 Liquid Glass 平台；原生控件自动获得这种效果，RN 自绘控件没有。

## 5. App Store 审核与截图

- 截图：“iPad (if your app supports iPadOS): At least one screenshot for iPad 13-inch display.” 13 英寸可用尺寸：2064×2752、2752×2064、2048×2732、2732×2048 px，并标注“Required if app runs on iPad”。界面一致时只需提供最高分辨率，“App Store Connect automatically scales them down”。每种尺寸 1–10 张，jpeg/png，不能带 alpha（[Screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications)）。
- 2.4.1 现行原文：“To ensure people get the most out of your app, iPhone apps should run on iPad whenever possible.”；2.3.3：“Screenshots should show the app in use, and not merely the title art, login page, or splash screen.”（[App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)）。页面较长，后段 14 KB 没有读到，launch screen 相关条款以 TN3192 / TN3208 为准。
- launch screen：iOS / iPadOS 27 起是 App Store 提交的硬性要求（[TN3192](https://developer.apple.com/documentation/technotes/tn3192-migrating-your-app-from-the-deprecated-uirequiresfullscreen-key) 引 TN3208）。Expo 生成的工程有 `UILaunchStoryboardName = SplashScreen`。
- 不开 `supportsTablet` 时，iPhone 版在 iPad 上以兼容模式运行；按 WWDC26 278，iOS 27 上它是可自由缩放的 phone idiom 窗口。审核是否会因此要求适配，一手来源只有 2.4.1 的「whenever possible」，**未证实**会被拒。

---

## 6. 推送调研复核（相对 [agent-status-push.md](./agent-status-push.md)，2026-11-25）

复核基线：`expo/expo` `main` 从 `9e797639` 到 `cdb4c90`，共 30 个提交（GitHub compare API）；npm 已发布 `expo-notifications` 58.1.9、`expo-widgets` 58.0.29。注意：`main` 分支 `package.json` 写的是 `expo-notifications` 58.1.6、`expo-widgets` 58.0.23，比 npm 已发布版本落后，原文档引用的「58.1.6 / 58.0.23」实为 `main` 上的版本字符串；Sigo 实装的是 `~58.1.9`。

| 项目                                                                                                                                                                             | 结论                                                                                                                                                                                                                                                                                                  | 依据                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live Activities 时长上限（8h 活跃 + 锁屏最多 4h，共 12h）、静态加动态数据 4 KB                                                                                                   | **无变化**                                                                                                                                                                                                                                                                                            | [Displaying live data with Live Activities](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities) 原文仍为“active for up to eight hours”“maximum of 12 hours”“combined size of 4 KB”             |
| ActivityKit 推送（`apns-push-type: liveactivity`、topic 后缀、priority 5/10 预算、push-to-start 17.2+、iOS 18+ `input-push-token` / `input-push-channel`、broadcast 不能 start） | **无变化**                                                                                                                                                                                                                                                                                            | [Starting and updating Live Activities with ActivityKit push notifications](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)。页面没有提到 iOS 26/27 新字段 |
| Live Activity 平台                                                                                                                                                               | **新增事实**：文档现写“Live Activities are available on iPhone, iPad, and the Mac”，并提到可显示在 menu bar；另提到 “iPhone 18 Pro displays two simultaneous Live Activities in the Dynamic Island”。iPad 从哪个系统版本开始支持，页面未写，**未证实**                                                | 同上                                                                                                                                                                                                                                        |
| Live Activity 按钮认证                                                                                                                                                           | **无变化**。`AppIntent.authenticationPolicy` 默认仍为 `alwaysAllowed`，“including when the device is locked”。`expo-widgets@58.0.29` 的 `LiveActivityUserInteraction: LiveActivityIntent` 仍未设置 `authenticationPolicy`                                                                             | [authenticationPolicy](https://developer.apple.com/documentation/appintents/appintent/authenticationpolicy)；npm 包 `ios/Widgets/AppIntent.swift` 第 104 行                                                                                 |
| iOS 通知动作 `authenticationRequired`                                                                                                                                            | **无变化**，“The action can be performed only on an unlocked device.”，iOS 10+，未弃用                                                                                                                                                                                                                | [authenticationRequired](https://developer.apple.com/documentation/usernotifications/unnotificationactionoptions/authenticationrequired)                                                                                                    |
| `expo-notifications` Android `isAuthenticationRequired` / `setAuthenticationRequired`                                                                                            | **无变化，仍不支持**。`main@cdb4c90` 的 `Records.kt` 中 `Options` 只有 `opensAppToForeground`；npm 58.1.9 的 Android 源码不含 `authenticationRequired`；GitHub 代码检索 `setAuthenticationRequired repo:expo/expo` 结果为 0                                                                           | [Records.kt](https://github.com/expo/expo/blob/main/packages/expo-notifications/android/src/main/java/expo/modules/notifications/notifications/categories/Records.kt)                                                                       |
| `expo-notifications` 期间改动                                                                                                                                                    | 只有两项无关改动：移除 `abort-controller` polyfill（#54186）；iOS App 在 Mac 上被拒授权时 `requestPermissionsAsync` 正常 resolve（#52828，未发版）。58.1.7–58.1.9 changelog 只有依赖更新和 Expo Go 导入修复（#52182）                                                                                 | compare `9e797639...cdb4c90`；npm 包 CHANGELOG                                                                                                                                                                                              |
| Android 16 Live Updates                                                                                                                                                          | **平台无变化**：要求（Standard / BigText / Call / Progress / Metric Style、`POST_PROMOTED_NOTIFICATIONS`、`setRequestPromotedOngoing`、ongoing、`contentTitle` 等）及用途限制（chat messages、alerts 不当，“Don't allow activities triggered by other parties”）与原文一致；另有说明 OEM 可加额外条件 | [Live Updates](https://developer.android.com/develop/ui/views/notifications/live-update)                                                                                                                                                    |
| Expo 对 Live Updates 的支持                                                                                                                                                      | **无变化，仍不支持**。`expo/expo` 代码检索 `setRequestPromotedOngoing`、`ProgressStyle` 均为 0；`POST_PROMOTED_NOTIFICATIONS` 只出现在文档的权限列表数据 `docs/components/plugins/permissions/data/android.json` 中                                                                                   | GitHub code search                                                                                                                                                                                                                          |

---

## 对 Sigo 的含义

1. **开 iPad 支持的配置成本很低**：`app.json` 加 `ios.supportsTablet: true`，不设 `requireFullScreen`，`orientation` 保持 `default`。prebuild 会处理 device family、iPad 方向和 `UIRequiresFullScreen: false`。工程已是 scene 生命周期，可以保留单 scene；多窗口另行评估。真正的工作量在「任意宽度都能正确布局」：iPadOS 26 的窗口可以缩到 compact，iOS 27 上连 iPhone 版在 iPad 上也会被自由缩放，所以无论是否开平板支持，都要按宽度自适应。
2. **断点只能自己定，再实测验证**：Apple 不给 size class 的数值阈值，也不给最小窗口宽度，只要求「按可用尺寸 / size class 布局、切换非破坏式」。Sigo 用 `useWindowDimensions` 的宽度做双栏切换时，阈值应来自「侧栏最小宽 + 终端最少可用列数」，并在 iPadOS 26 窗口化模式、并排、Slide Over 下实测。可选用原生 `sizeRestrictions.minimumSize` 表达偏好最小宽度，但系统不保证遵守。
3. **路线取舍的事实面**：原生 `UISplitViewController`（expo-router SplitView）目前是 alpha 加 experimental，且要求 Sigo 先迁到 expo-router 并放在根布局。`NativeTabs` 的侧栏不能表达「列表 + 详情」。`@expo/ui` 的 `NavigationSplitView` 已在依赖里，但嵌入 RN 终端视图未经验证。纯 JS 双栏与现有自管导航、Android 平板最一致，代价是没有系统侧栏外观。
4. **键盘输入基本到位，快捷键要原生补**：终端获得焦点时，硬件键盘已由 `expo-libghostty` 原生处理，按键栏（esc / ctrl / tab / 方向 / ⏎）对硬件键盘用户是冗余入口，不是唯一入口。⌘K 跳转搜索、⌘1/2 切换栏这类全局快捷键，以及 iPadOS 菜单栏，需要自写原生模块注册 `UIKeyCommand` / 菜单，因为 RN iOS 没有 JS 层按键事件。hover 效果要实测 `onPointerEnter` 后再定。
5. **上架**：开平板后每次提交至少要一张 13 英寸 iPad 截图，且要展示双栏实际使用。iOS 27 SDK 起 launch screen 是硬性要求，Expo 已满足。
6. **推送方案不需要改**：原文档的结论全部成立。唯一新事实是 Live Activities 现在也在 iPad 和 Mac 上提供，iPad 版 Sigo 可以复用同一套 Live Activity，但最低系统版本待查。
