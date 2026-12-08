# Agent 状态推送：锁屏交互通知、实时活动与撤回：调研

调研日期：2026-11-25。只用一手来源：Apple Developer 文档（经 `developer.apple.com/tutorials/data/documentation/...` 的 JSON 读取）与 WWDC 视频页、Expo 官方文档与博客、`expo/expo` 源码（`main` 分支，提交 `9e797639`，2026-11-25；`expo-notifications` 58.1.6，`expo-widgets` 58.0.23）、Firebase 与 Android Developers 官方文档。

背景：Companion 现在经 Expo Push API 发端到端加密推送，可见文案固定，`data` 里只有 AES-GCM 密封的 `deliveryId`。设计稿想要：锁屏展开通知看到问题文本、直接按 1/2/⏎ 或回复文本（需解锁才送达）；锁屏实时活动显示「等你处理 N / 进行中 N / 今天完成 N」；请求在别处处理后撤掉或替换通知。

## 结论摘要

- **锁屏展开看明文问题可行，但要 iOS Notification Service Extension（NSE）。** 推送带 `mutable-content: 1` 和 `alert`，NSE 在显示前约 30 秒内解密并改写标题正文。Apple 文档把“解密”列为 NSE 的典型用途。Expo Push 支持 `mutableContent`，但 `expo-notifications` 的 config plugin 不生成 NSE，要自写 config plugin。置信度：高。
- **按钮和文本回复需解锁：iOS 由系统保证，Android 走 Expo 时做不到。** iOS 的 `UNNotificationActionOptions.authenticationRequired` 是“只能在已解锁设备上执行”，`UNTextInputNotificationAction` 提供文本回复。Android 原生有 `setAuthenticationRequired`（API 31+）和 `RemoteInput`，但 `expo-notifications` 的 Android 实现只读 `opensAppToForeground`，忽略 `isAuthenticationRequired`。置信度：高（源码核实）。
- **实时活动（Live Activity）不能经 Expo Push Service 发。** `liveactivity` 推送类型只对 token 认证（.p8）的 APNs 连接开放，Expo 推送字段里没有对应项，需 Companion 或服务端直连 APNs。客户端有 Expo 官方的 `expo-widgets`，用 TSX 写 Live Activity，并提供 push token 与 push-to-start token。置信度：高（“Expo 不支持”指文档中未见）。
- **Live Activity 硬约束**：最多活跃 8 小时，结束后在锁屏最多再留 4 小时（总计 12 小时）。静态加动态数据合计不超过 4 KB。push-to-start 需 iOS 17.2+。priority 10 计入预算，priority 5 不计入。“一直挂着的今日计数器”跨不过 8 小时上限。置信度：高。
- **撤掉或替换通知**：iOS 用 `apns-collapse-id` 替换已送达通知（Expo `collapseId` 对应它）。远程“删除”没有直接 API，只能发后台推送唤醒 App 后调 `removeDeliveredNotifications`，Apple 建议每小时不超过两三条，force quit 后不送达。Android 用 Expo `tag` 替换；删除要发 data-only 推送，再由 App 端 `dismissNotificationAsync`。置信度：高（链路为推断）。
- **实时活动可以显示详情，但密钥不能放钥匙串（SIGO-73 真机 spike）。** Live Activity 的 Widget Extension 渲染时读钥匙串一律返回 `-25291`（`errSecNotAvailable`），前台、解锁、锁定都一样；同一把密钥放进 App Group 容器文件（`completeUntilFirstUserAuthentication`）后，锁定状态下的重渲染也能解密出问题原文。扩展对 App Group 容器只读，写文件返回 `513`。锁屏上点实时活动按钮，三种 `authenticationPolicy`（含默认 `alwaysAllowed`）在设备锁定时都先弹系统解锁界面。Time Sensitive 键名 `com.apple.developer.usernotifications.time-sensitive` 已核实。置信度：高（iPhone 16 / iOS 26.7.3 实测）。
- **Android 16 Live Updates 只部分对应“实时活动”。** 它要求 ongoing、用户发起、时效性强，并明确把 alerts、chat messages 列为不当用途；`POST_PROMOTED_NOTIFICATIONS` 与 `setRequestPromotedOngoing` 标注为 36.1。Expo 源码里没有相关支持。置信度：高。

---

## 1. iOS Live Activities（ActivityKit）

### push token 与轮换

- 每个 Activity 的更新 token 从 `pushTokenUpdates` 异步序列获取。原文：“observe push token updates using the `pushTokenUpdates` asynchronous sequence. This makes sure you receive the first push token, and any updates to it.” token 会轮换：“The push token for a Live Activity may change throughout its duration … invalidate the previous, now-outdated token on your server”。收到新 token 时 App 会获得后台运行时间（[Starting and updating Live Activities with ActivityKit push notifications](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)）。
- **push-to-start token**：`pushToStartTokenUpdates`，可用版本为 **iOS / iPadOS 17.2+**（[API 页](https://developer.apple.com/documentation/activitykit/activity/pushtostarttokenupdates)）。不必先在 App 内启动 Activity 就能拿到它。文档写明 iOS 17.1 及更早版本不能用推送启动 Live Activity（[同上指南](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)）。与预设一致。
- iOS 18+ 的 start 推送可带 `"input-push-token": 1`，让系统为新 Activity 签发更新 token；也可带 `"input-push-channel"` 改用广播频道（同上）。
- start 推送必须带 `alert`、`attributes-type`、`attributes`，update 的 `alert` 可选（同上）。Expo 博客补充：start 漏了 `alert` 时 APNs 照样接受，但设备上不会启动（[Expo blog, 2026-10-01](https://expo.dev/blog/live-activities-with-expo-end-to-end-client-and-backend)）。

### APNs 头与 payload 上限

- 请求头：`apns-push-type: liveactivity`，`apns-topic: <bundleID>.push-type.liveactivity`，`apns-priority` 取 5 或 10（[指南](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)）。
- **必须用 token 认证（.p8）**：WWDC23 原文“This push type is only available to servers with token-based connection to APNs.”（[WWDC23 10185](https://developer.apple.com/videos/play/wwdc2023/10185/)）。指南本身只说要建 token-based 连接，没写成硬性要求；以 WWDC 原话为准。
- **大小**：APNs 普通推送 payload 上限 4 KB（4096 bytes），VoIP 为 5 KB（[Sending notification requests to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)）。另外 Live Activity 的静态加动态数据“can't exceed a combined size of 4 KB”（[Displaying live data with Live Activities](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities)）。

### 更新频率预算

- 不指定 priority 时默认 10，计入系统预算，超出“the system may throttle”。priority 5 不计入预算，Apple 建议优先用 5（[指南](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)）。WWDC23 说预算“depending on the device condition”（[WWDC23 10185](https://developer.apple.com/videos/play/wwdc2023/10185/)）。**具体配额数字未公开，未证实。**
- `NSSupportsLiveActivitiesFrequentUpdates = YES` 放宽高频更新。用户可在设置中关闭，App 用 `frequentPushesEnabled` 检测，该值变化时系统会结束所有进行中的 Activity（同上两处来源）。

### 时长

- 最多活跃 8 小时，之后系统自动结束并从灵动岛移除；锁屏上最多再保留 4 小时，“a Live Activity remains on the Lock Screen for a maximum of 12 hours”（[Displaying live data](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities)）。与预设一致。
- 结束时可用 `dismissal-date` 立即移除（填过去时间），或在 4 小时窗口内自定义移除时间（[指南](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)）。

### 交互按钮与锁屏执行

- Live Activity 可以放 SwiftUI `Button` / `Toggle`，需配合 App Intents（[Displaying live data](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities)）。`LiveActivityIntent` 从 iOS 17.0 起可用；执行时系统在后台拉起 App 进程，不打开 App（[LiveActivityIntent](https://developer.apple.com/documentation/appintents/liveactivityintent)）。
- **锁屏执行是否要解锁**：取决于 intent 的 `authenticationPolicy`。默认值 `alwaysAllowed`，原文“allows the intent to run without authentication, including when the device is locked”（[AppIntent.authenticationPolicy](https://developer.apple.com/documentation/appintents/appintent/authenticationpolicy)）。可选 `requiresAuthentication` 与 `requiresLocalDeviceAuthentication`，后者“requires the person to unlock the device running the intent”（[IntentAuthenticationPolicy](https://developer.apple.com/documentation/appintents/intentauthenticationpolicy)）。**真机结论（SIGO-73，iPhone 16 / iOS 26.7.3）：设备锁定时，锁屏实时活动上的按钮不论 intent 设为 `alwaysAllowed`、`requiresAuthentication` 还是 `requiresLocalDeviceAuthentication`，点击都先弹出系统解锁界面（Face ID，失败回落到密码）；取消则 intent 不执行，认证通过后 intent 在 App 进程里执行（日志带锁定探针 `unlocked(0)`）。设备已被 Face ID 注视解锁、仍停在锁屏界面时，三种按钮都直接执行，不再弹窗。** 推论：锁屏按钮天然“需解锁才送达”，但做不到“锁着也能一键批准”；设 `requiresLocalDeviceAuthentication` 可把这一点写进代码而不依赖系统当前行为。

### 是否需要 Widget Extension

- 需要。原文“add code to your existing widget extension or create a new widget extension … Live Activities use WidgetKit functionality and SwiftUI”。不提供小组件也能只为 Live Activity 建 extension（[Displaying live data](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities)）。

### Expo 支持

- **官方 `expo-widgets`**（SDK 58，推荐 `~58.0.29`，不能在 Expo Go 中用）：用 `'widget'` 指令的 TSX 组件配合 `@expo/ui/swift-ui` 写 Live Activity，库自带 Live Activity target，不需要写 Swift。config 项 `enablePushNotifications` 加 `aps-environment`，`frequentUpdates` 设置 `NSSupportsLiveActivitiesFrequentUpdates`。提供 `addPushToStartTokenListener`（iOS 17.2+）、`instance.getPushToken()` / `addPushTokenListener()`。远程推送的 `content-state` 必须是 `{ name, props: JSON 字符串 }` 这种包装形态（[expo-widgets 文档](https://docs.expo.dev/versions/latest/sdk/widgets/)）。
- `expo-widgets` 的 Live Activity 按钮在源码里实现为 `LiveActivityUserInteraction: LiveActivityIntent`，没有设置 `authenticationPolicy`，即默认 `alwaysAllowed`（[AppIntent.swift](https://github.com/expo/expo/blob/main/packages/expo-widgets/ios/Widgets/AppIntent.swift)）。要“需解锁才执行”，得 fork 或打补丁。文档只写了 widget 按钮，Live Activity 按钮的 JS API 是否完整开放：**未证实**。SIGO-73 的真机结果是锁定时 `alwaysAllowed` 也会弹解锁界面，所以 `expo-widgets` 不设 `authenticationPolicy` 并不会让锁屏按钮绕过解锁；要把策略写死仍需补丁。
- 社区库：Software Mansion 的 `expo-live-activity`（[GitHub](https://github.com/software-mansion-labs/expo-live-activity)），同样有 `enablePushNotifications` 与 push-to-start token 监听。本次未深入核对。
- **Live Activity 推送能否经 Expo Push Service 发：与预设不符，不能。** Expo 推送消息格式没有 push type、`liveactivity` 或 `content-state` 相关字段（[Sending notifications](https://docs.expo.dev/push-notifications/sending-notifications/)）。Expo 的官方端到端博客也是后端用自签 ES256 `.p8` JWT 直连 APNs（[Expo blog](https://expo.dev/blog/live-activities-with-expo-end-to-end-client-and-backend)）。博客另提一个坑：token 跟随构建签名的 `aps-environment`，发错 sandbox / production 主机会返回 `400 BadDeviceToken`。

## 2. iOS 通知

### 动作选项与文本输入

- `UNNotificationActionOptions`：`authenticationRequired` 为“The action can be performed only on an unlocked device.”；`foreground` 为“The action causes the app to launch in the foreground.”；`destructive` 只改外观（[UNNotificationActionOptions](https://developer.apple.com/documentation/usernotifications/unnotificationactionoptions)）。
- `UNTextInputNotificationAction`（iOS 10+）：系统显示输入框或听写，文本放进 response 交给 App（[文档](https://developer.apple.com/documentation/usernotifications/untextinputnotificationaction)）。
- 非 foreground 的动作由系统在后台拉起 App，交给 `userNotificationCenter(_:didReceive:withCompletionHandler:)` 处理。文档提醒：锁屏时响应动作，以 complete 保护级别加密的文件不可读（[Declaring your actionable notification types](https://developer.apple.com/documentation/usernotifications/declaring-your-actionable-notification-types)）。推论：后台处理动作时，解密密钥不能放在 `NSFileProtectionComplete` 文件里，Keychain 可访问性也要相应选择。
- 远程推送靠 `aps.category` 绑定类别；“The system displays actions only for notifications whose payload contains a valid category identifier string.”（同上）

### NSE 解密改写

- 触发条件：payload 带 `mutable-content: 1`，且有含 title / subtitle / body 的 `alert`。用户关闭了提醒，或推送只有声音和角标时，NSE 不运行（[Modifying content in newly delivered notifications](https://developer.apple.com/documentation/usernotifications/modifying-content-in-newly-delivered-notifications)）。
- 时限“only about 30 seconds”。超时会回调 `serviceExtensionTimeWillExpire()`，须立即交回内容；两处都没调 completion handler 时，系统显示原始内容（同上）。与预设一致。
- 文档列出的典型用途第一条就是“Decrypt data sent in an encrypted format”，官方示例就是解密密文后改写 body（同上）。

### payload 与 collapse

- payload 上限 4 KB（4096 bytes），VoIP 5 KB（[Generating a remote notification](https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification)、[Sending notification requests to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)）。
- `apns-collapse-id`：同值合并为一条通知展示，值不超过 64 bytes（[Sending notification requests to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)）。可用来“替换”，例如把同一请求的通知改成“已在别处处理”。

### 远程移除

- `removeDeliveredNotifications(withIdentifiers:)` 只能在设备上调用，异步移除指定通知（[文档](<https://developer.apple.com/documentation/usernotifications/unusernotificationcenter/removedeliverednotifications(withidentifiers:)>)）。APNs 没有“删除已送达通知”的请求。与预设一致。
- 远程撤回要发后台推送：`aps` 里只放 `content-available: 1`，`apns-push-type: background`，必须用 priority 5，用 10 报错（[Sending notification requests to APNs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)）。节流原文“don't try to send more than two or three per hour”；App 有 30 秒执行；被 force quit 时系统丢弃该推送（[Pushing background updates to your App](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app)）。与预设一致：不可靠，只能尽力而为。

### Interruption level 与 entitlement

- `interruption-level` 可取 `passive` / `active` / `time-sensitive` / `critical`，iOS 15+（[UNNotificationInterruptionLevel](https://developer.apple.com/documentation/usernotifications/unnotificationinterruptionlevel)、[Generating a remote notification](https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification)）。
- **Time Sensitive**：在 Xcode 里开对应 capability 即可，不需要审批。**Critical** 原文“will continue to require an approved entitlement”（[WWDC21 10091](https://developer.apple.com/videos/play/wwdc2021/10091/)）。entitlement 键名已核实为 `com.apple.developer.usernotifications.time-sensitive`（布尔，`true`）：Xcode 26.5 内置的门户能力表 `DVTPortal.framework/.../DVTPortalCachedPortalCapabilities.json` 中 `USERNOTIFICATIONS_TIMESENSITIVE` 的 `profileKey` 即此键，`canRequestFromPortal: false`、`distributionApprovalRequired: false`，`supportedProductTypes` 只有 `application`（主 App）与 watchKit 扩展，不能加在扩展上；SIGO-73 用自动签名构建时，Apple 新签发的开发描述文件 `Entitlements` 里同样带这个键（SIGO-73）。
- **Communication 不是 interruption level，与预设不符。** 它是另一套机制：开 Communication Notifications capability，在 `NSUserActivityTypes` 声明 `INSendMessageIntent` / `INStartCallIntent`，在 NSE 里 donate intent 并用 `content.updating(from:)` 改写内容（[Implementing communication notifications](https://developer.apple.com/documentation/usernotifications/implementing-communication-notifications)）。WWDC21 只把 StartCall / SendMessage 列为相关 intent，面向“communications from people”（[WWDC21 10091](https://developer.apple.com/videos/play/wwdc2021/10091/)）。agent 提问不是人发的消息，套用有审核风险（推断）。

## 3. Expo Push Service 与 expo-notifications

### 推送字段

[Sending notifications – Message request format](https://docs.expo.dev/push-notifications/sending-notifications/) 中有以下字段：

| 需求         | Expo 字段                                                     | 映射                                                                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 类别         | `categoryId`（Android、iOS）                                  | iOS `aps.category`；Android 由 `expo-notifications` 从 data 读 `categoryId`（[NotificationData.kt](https://github.com/expo/expo/blob/main/packages/expo-notifications/android/src/main/java/expo/modules/notifications/notifications/model/NotificationData.kt)） |
| NSE          | `mutableContent`（iOS）                                       | `mutable-content`                                                                                                                                                                                                                                                 |
| 后台推送     | `contentAvailable`（iOS，`_contentAvailable` 已弃用但仍接受） | `aps.content-available`                                                                                                                                                                                                                                           |
| 打断级别     | `interruptionLevel`（iOS）                                    | `aps.interruption-level`                                                                                                                                                                                                                                          |
| 合并或替换   | `collapseId`（Android、iOS）                                  | iOS 映射为 `apns-collapse-id`，会替换已显示通知；Android 映射为 FCM `collapse_key`，**不替换**已显示通知                                                                                                                                                          |
| Android 替换 | `tag`（Android）                                              | FCM `notification.tag`，替换同 tag 的已显示通知                                                                                                                                                                                                                   |
| 分组         | `threadId`                                                    | iOS `thread-id`                                                                                                                                                                                                                                                   |
| 优先级       | `priority`：`default` / `normal` / `high`                     | normal 对应 APNs 5，high 对应 10                                                                                                                                                                                                                                  |

总 payload 上限 4096 bytes（超出报 `MessageTooBig`）。每个项目 600 条/秒，单次请求最多 100 条（同上）。没有任何 Live Activity 或 push type 字段。

### setNotificationCategoryAsync

- 签名 `setNotificationCategoryAsync(identifier, actions, options)`，标为 Android、iOS 都支持。`NotificationAction` 有 `identifier`、`buttonTitle`、`textInput { placeholder, submitButtonTitle }`、`options { isAuthenticationRequired, isDestructive, opensAppToForeground }`；`NotificationCategoryOptions` 仅 iOS（[expo-notifications 文档](https://docs.expo.dev/versions/latest/sdk/notifications/)）。
- **iOS**：三个 options 分别映射为 `.authenticationRequired` / `.destructive` / `.foreground`（[TriggerRecords.swift](https://github.com/expo/expo/blob/main/packages/expo-notifications/ios/ExpoNotifications/Notifications/TriggerRecords.swift)）。
- **Android：与文档字面不符。** `Records.kt` 的 `Options` 只有 `opensAppToForeground`（默认 `true`），`isAuthenticationRequired` 和 `isDestructive` 被丢弃（[Records.kt](https://github.com/expo/expo/blob/main/packages/expo-notifications/android/src/main/java/expo/modules/notifications/notifications/categories/Records.kt)）。`textInput` 会构造 `RemoteInput`，用 `placeholder` 作 label，`submitButtonTitle` 未使用（[ExpoNotificationBuilder.kt](https://github.com/expo/expo/blob/main/packages/expo-notifications/android/src/main/java/expo/modules/notifications/notifications/presentation/builders/ExpoNotificationBuilder.kt)）。全仓 `expo-notifications` 源码没有调用 `setAuthenticationRequired`。
- 后台收到推送：`registerTaskAsync` 加 `expo-task-manager`。被杀进程后只有 headless 推送（只含 `data`，iOS 需 `contentAvailable: true`）能触发；仅 Android 上动作点击也会在后台触发该 task。`dismissNotificationAsync(id)` 与 `getPresentedNotificationsAsync()` 双端可用。iOS config plugin 项 `enableBackgroundRemoteNotifications` 会加 `remote-notification` 后台模式（[expo-notifications 文档](https://docs.expo.dev/versions/latest/sdk/notifications/)）。
- Android 推送 ID：`expo-notifications` 把远程消息 data 里的 `tag` 作为通知 ID，同 tag 替换托盘中的旧通知（[FirebaseMessagingDelegate.kt](https://github.com/expo/expo/blob/main/packages/expo-notifications/android/src/main/java/expo/modules/notifications/service/delegates/FirebaseMessagingDelegate.kt)）。

### 在 Expo 里加 NSE

- `expo-notifications` 的 config plugin（`plugin/src/withNotificationsIOS.ts` 等）不生成 NSE target（源码 grep 无相关代码）。Expo 文档给的做法：CNG 项目写 config plugin 在 prebuild 阶段加 target，或用自带 config plugin 的库；EAS 构建还要在 `extra.eas.build.experimental.ios.appExtensions` 声明扩展，以便生成凭据（[iOS App Extensions](https://docs.expo.dev/build-reference/app-extensions/)）。`richContent` 字段说明里写明 iOS 需加 NSE target，并给出示例 PR（[expo/expo#36202](https://github.com/expo/expo/pull/36202)，见 [Sending notifications](https://docs.expo.dev/push-notifications/sending-notifications/)）。
- NSE 是独立进程，解密密钥要经 App Group 或共享 Keychain access group 让扩展读到（推断，属标准做法，本次未逐条引文）。注意：SIGO-73 实测 Live Activity 的 Widget Extension 读共享钥匙串返回 `-25291`；NSE 是另一类扩展，现有实现（SIGO-76）读钥匙串在真机上**未证实**，需要真机推送核对，读不到时同样改为 App Group 文件。

## 4. Android

### FCM 消息类型与优先级

- 通知消息由 FCM SDK 自动处理，App 在后台时直接进托盘，data 部分要等用户点击才交给 App；data 消息总是交给 App 回调处理。两种类型的 payload 上限都是 4096 bytes（[Set message type](https://firebase.google.com/docs/cloud-messaging/customize-messages/set-message-type)）。
- `expo-notifications` 的 Android 端按 data 里的 `title` / `message` / `categoryId` / `tag` 等字段自行构造通知；源码注释写“data-only push notifications are, in fact, presented”（[NotificationData.kt](https://github.com/expo/expo/blob/main/packages/expo-notifications/android/src/main/java/expo/modules/notifications/notifications/model/NotificationData.kt)）。因此 App 层代码能在显示前运行，相当于 Android 上的“NSE”（推断，Expo 文档未明确描述其 FCM 消息形态）。
- 高优先级：FCM 会尽量立即投递并唤醒设备；Doze 下可能延迟；“If FCM detects a pattern in which messages don't result in user-facing notifications, your messages may be deprioritized”（[Message priority](https://firebase.google.com/docs/cloud-messaging/android/message-priority)）。**没有公开的数字配额，未证实。** 推论：data-only 的“撤回”推送不产生可见通知，量大了会被降级。

### 直接回复与锁屏解锁

- `RemoteInput` 直接回复从 Android 7.0（API 24）起可用；处理完要用同 ID 重新 `notify()` 收起回复 UI（[Create a notification](https://developer.android.com/develop/ui/views/notifications/build-notification)）。同页：最多 3 个动作按钮；`setVisibility` 有 `VISIBILITY_PRIVATE` / `SECRET`，还可 `setPublicVersion` 给锁屏一个脱敏版本；更新通知过频会被丢弃；`cancel()` / `setTimeoutAfter()` 用于移除。
- `Notification.Action.Builder.setAuthenticationRequired(boolean)`，**API 31**：为 `true` 时，锁屏触发会先弹 keyguard，认证成功后才发 PendingIntent；为 `false` 时“the OS will decide whether authentication should be required”（[Notification.Action.Builder](<https://developer.android.com/reference/android/app/Notification.Action.Builder#setAuthenticationRequired(boolean)>)）。与预设一致。Expo 没有暴露它，见上节。

### Android 16 Live Updates

- Promoted ongoing notification 显示在通知栏顶部、锁屏，并以状态栏 chip 呈现，默认展开且不可折叠。要求：Standard / `BigTextStyle` / `CallStyle` / `ProgressStyle` / `MetricStyle`；声明 `POST_PROMOTED_NOTIFICATIONS`；`setRequestPromotedOngoing`；ongoing；有 `contentTitle`；不能用自定义 `RemoteViews`，不能是组摘要，不能 colorized，channel 不能是 `IMPORTANCE_MIN`。OEM 可加额外条件（[Live Updates](https://developer.android.com/develop/ui/views/notifications/live-update)）。
- API 级别：`ProgressStyle` 为 API 36（[ProgressStyle](https://developer.android.com/reference/android/app/Notification.ProgressStyle)）；`POST_PROMOTED_NOTIFICATIONS` 与 `setRequestPromotedOngoing` 标为“version 36.1”（[Manifest.permission](https://developer.android.com/reference/android/Manifest.permission)、[Notification.Builder](https://developer.android.com/reference/android/app/Notification.Builder)）。
- **是否对应“实时活动”：部分对应，且用途受限。** 官方使用准则要求 ongoing、user-initiated、time-sensitive，并把“Ads, promotions, chat messages, alerts, upcoming calendar events”列为不当用途；还写着“Don't allow activities triggered by other parties to generate Live Updates”（同上）。“agent 正在跑任务”可以算用户发起的进行中活动；“等你处理 N”更像 alert，不宜放进 Live Update。它是本地通知 API，没有 APNs `liveactivity` 那样的独立推送通道，更新要靠 App 收 FCM 后重新 `notify()`（推断）。`expo-notifications` / `expo-widgets` 源码里没有 promoted / `ProgressStyle` 相关代码，`expo-widgets` 文档写明 Live Activities 仅 iOS（[expo-widgets](https://docs.expo.dev/versions/latest/sdk/widgets/)）。

---

## 对 Sigo 的含义

1. **端到端加密和锁屏明文可以兼得，但要原生扩展。** iOS 加 NSE（自写 config plugin），在 NSE 内用共享 Keychain 里的设备密钥解开 `deliveryId` 或密文，再改写 title/body；Companion 发送时加 `mutableContent: true`，fallback 文案保留现在的固定文本。整个 payload 4 KB 封顶，问题全文放不下时，NSE 只能在约 30 秒内拉取，或显示截断文本。
2. **“1/2/⏎ 需 Face ID 才送达”在 iOS 上可用 Expo 原生能力实现**：`setNotificationCategoryAsync` 加 `isAuthenticationRequired: true` 和 `textInput`，推送带 `categoryId`。Android 走 Expo 时这一保证会丢失（`isAuthenticationRequired` 被忽略），要么给 `expo-notifications` 打补丁调用 `setAuthenticationRequired(true)`（API 31+），要么 Android 动作改成 `opensAppToForeground` 进 App 再确认。低于 API 31 的设备没有解锁保证。
3. **实时活动要单独的 APNs 通道**：Companion 或 Sigo 服务端持有 `.p8` key 直连 APNs，Expo Push 无法代发。客户端用 `expo-widgets`；按钮默认 `alwaysAllowed`，锁屏上不需解锁就会执行，所以 Live Activity 上不放审批类按钮，只做展示和跳转。8 小时上限加 4 KB 上限，决定了它适合“一段 agent 会话”，不适合“全天计数器”；“今天完成 N”要接受每 8 小时被系统结束、重新 push-to-start（17.2+）。
4. **撤回按“替换优先、删除尽力”设计**：iOS 用 `collapseId`（对应 `apns-collapse-id`，不超过 64 bytes）把同一请求的通知替换成“已在别处处理”；Android 用 `tag`。注意 Expo 的 `collapseId` 在 Android 上不替换已显示通知。真正删除依赖后台推送（iOS 每小时两三条，force quit 后失效）或下次打开 App 时用 `getPresentedNotificationsAsync` + `dismissNotificationAsync` 对账清理。
5. **不碰 Communication Notifications 和 Critical**：前者语义是人对人消息，后者需 Apple 审批。Time Sensitive 只需开 capability，可用于“agent 在等你”。Android 16 Live Updates 只适合“进行中”的会话状态，不适合放“等你处理”提醒，且 Expo 没有支持，需自写原生模块，可延后。

## 5. 真机 spike 结论（SIGO-73）

2026-11-26，iPhone 16，iOS 26.7.3，Xcode 26.5。原型工程在 `prototype/live-activity-decrypt` 分支（不合 main）：独立主 App + Live Activity Widget Extension，钥匙串写法与 Sigo 的 SecureStore 一致（service `sigo.push:no-auth`、访问组为 App Group、`AfterFirstUnlockThisDeviceOnly` 与 `WhenUnlockedThisDeviceOnly` 各一把），同一把密钥另存一份到 App Group 容器文件（`completeUntilFirstUserAuthentication`）。content-state 只带登记号和 AES-256-GCM 密文（AAD 同推送），Widget 渲染时自己取密钥解密，并把取密钥的结果显示在卡片上。

| 问题                                                 | 结论                                                                                                   | 依据                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Widget 渲染时能否从 App Group 共享钥匙串读密钥并解密 | **不能。** `SecItemCopyMatching` 返回 `-25291`（`errSecNotAvailable`），App 在前台、设备解锁时也一样。 | 锁屏卡片 `key=-25,291`、「解密失败」，渲染时间 16:44:32，App 正在前台                                                                              |
| 换成 App Group 文件能否解密                          | **能**，设备锁定时的重渲染也能。                                                                       | 卡片 `kc=-25,291 file=ok`、「解密成功(file)」，显示问题原文；16:51:57 那次更新时 App 日志为 `protectedData=false`，卡片 `render 16:51:57`、第 2 版 |
| 扩展能否写 App Group                                 | 不能，写文件返回 `513`（`NSFileWriteNoPermissionError`），写 UserDefaults 也没有落盘。                 | 卡片 `log=513`；拉回的 App Group 偏好里没有 Widget 写的条目                                                                                        |
| 主 App 锁定时能否读钥匙串                            | `AfterFirstUnlock` 能，`WhenUnlocked` 返回 `-25308`。                                                  | App 日志 `update afu ok, protectedData=false`、`update wu reseal failed … -25308`                                                                  |
| Time Sensitive entitlement 键名                      | `com.apple.developer.usernotifications.time-sensitive`，布尔，只适用主 App，不需审批。                 | Xcode 26.5 门户能力表；Apple 新签发描述文件的 `Entitlements`                                                                                       |
| 锁屏按钮在需要认证时的表现                           | 设备锁定时三种策略都先弹系统解锁界面，取消不执行，认证后执行；设备已被 Face ID 注视解锁时直接执行。    | 解锁界面截图；App 日志 `tap requiresLocalDeviceAuthentication @ 16:45:28 unlocked(0)`；锁定后点「默认」「需认证」均弹解锁界面且日志无执行记录      |

**对实时活动票（路线第 6 项）的影响：可以做详情（最前一条等你处理的标题与问题），前提是 Widget 用的展示密钥放 App Group 文件，而不是钥匙串。** 建议：

1. 展示密钥单独生成，只用于实时活动 content-state，不复用推送密钥。文件保护等级用 `completeUntilFirstUserAuthentication`，与锁屏通知显示明文的保护强度相当。
2. 详情本身会显示在锁屏上，是否显示仍跟随用户的「显示预览」偏好；密文和登记号之外不进 content-state。
3. 锁屏按钮只当“解锁后一步直达”，不承诺“锁着也能批准”；intent 显式设 `requiresLocalDeviceAuthentication`。`expo-widgets` 不支持设置该策略，若用它需补丁，或直接写原生 Widget Extension。
4. Live Activity 按钮由 App 进程执行，intent 里可以读钥匙串。
