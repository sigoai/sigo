import CryptoKit
import Foundation
import Security
import UserNotifications

// Sigo's Notification Service Extension: push payloads carry only placeholder copy and sealed content (AES-256-GCM, iv | ciphertext | tag).
// Before display, decrypt it using the key stored by the app in the shared Keychain and replace with the original prompt and tail lines.
// Whether body text appears on the Lock Screen is left to the system "Show Previews" setting. Format matches pushContentSchema and pushAlertText in @sigo/notifications/contract.

/// Matches the app's SecureStore options: keychainService "sigo.push" (SecureStore appends ":no-auth"),
/// and access group equal to the App Group. Keep changes in sync with apps/mobile/src/push-notifications.ts.
private let keychainService = "sigo.push:no-auth"
private let keychainGroup = "group.sh.sigo.app"
private let unreadableTitle = "Sigo"
private let unreadableBody =
  "Unable to decrypt this notification. Open Sigo to re-enable notifications."

struct BotPushTarget: Decodable {
  let category: String
}

struct WorkspacePushTarget: Decodable {
  let workspaceId: String
}

struct PushContent: Decodable {
  let workspace: WorkspacePushTarget?
  let membership: WorkspacePushTarget?
  let deliveryId: String
  let state: String
  let title: String
  let message: String?
  let tail: [String]
  let thread: String
  let bot: BotPushTarget?
}

final class NotificationService: UNNotificationServiceExtension {
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttempt: UNMutableNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      contentHandler(request.content)
      return
    }
    bestAttempt = content
    guard let envelope = Self.envelope(in: content.userInfo) else {
      // Not a sealed Sigo notification; display as-is.
      contentHandler(content)
      return
    }
    if let push = Self.open(envelope) {
      content.title = push.title.isEmpty ? unreadableTitle : push.title
      content.body = Self.body(of: push)
      content.threadIdentifier = push.thread
      // Lock-screen quick-reply actions are restricted to active terminal requests and Bot question cards (Decision 0053).
      let allowsQuickReply: Bool
      if push.workspace != nil || push.membership != nil || push.state == "handled" {
        allowsQuickReply = false
      } else if let bot = push.bot {
        allowsQuickReply = bot.category == "question"
      } else {
        allowsQuickReply = push.state == "blocked"
      }
      if !allowsQuickReply { content.categoryIdentifier = "" }
      if #available(iOS 15.0, *) {
        if push.state == "handled" || push.state == "done" {
          content.interruptionLevel = .passive
        } else if push.workspace != nil || push.membership != nil {
          content.interruptionLevel = .active
        } else if let bot = push.bot {
          switch bot.category {
          case "guardrail", "question": content.interruptionLevel = .timeSensitive
          default: content.interruptionLevel = .active
          }
        } else {
          switch push.state {
          case "blocked": content.interruptionLevel = .timeSensitive
          default: content.interruptionLevel = .active
          }
        }
      }
    } else {
      content.title = unreadableTitle
      content.body = unreadableBody
    }
    contentHandler(content)
  }

  override func serviceExtensionTimeWillExpire() {
    // Timed out before decrypting: show an explicit fallback notice instead of placeholder copy.
    if let contentHandler, let bestAttempt {
      bestAttempt.title = unreadableTitle
      bestAttempt.body = unreadableBody
      contentHandler(bestAttempt)
    }
  }

  /// Expo places push data in userInfo["body"] (also accepting "data"), either as a dictionary or a JSON string.
  static func envelope(in userInfo: [AnyHashable: Any]) -> (registration: String, sealed: String)? {
    for key in ["body", "data"] {
      var value = userInfo[key]
      if let text = value as? String, let data = text.data(using: .utf8) {
        value = try? JSONSerialization.jsonObject(with: data)
      }
      if let object = value as? [String: Any],
        let registration = object["registration"] as? String,
        let sealed = object["sealed"] as? String
      {
        return (registration, sealed)
      }
    }
    return nil
  }

  private static func key(for registration: String) -> SymmetricKey? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: Data("sigo.push-key.\(registration)".utf8),
      kSecAttrAccessGroup as String: keychainGroup,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecReturnData as String: true,
    ]
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let stored = item as? Data,
      let encoded = String(data: stored, encoding: .utf8),
      let raw = Data(base64Encoded: encoded),
      raw.count == 32
    else { return nil }
    return SymmetricKey(data: raw)
  }

  private static func open(_ envelope: (registration: String, sealed: String)) -> PushContent? {
    guard let key = key(for: envelope.registration) else { return nil }
    return open(envelope, with: key)
  }

  static func open(_ envelope: (registration: String, sealed: String), with key: SymmetricKey)
    -> PushContent?
  {
    guard let combined = Data(base64Encoded: envelope.sealed),
      let box = try? AES.GCM.SealedBox(combined: combined),
      let plaintext = try? AES.GCM.open(
        box, using: key, authenticating: Data("Sigo push v1\n\(envelope.registration)".utf8))
    else { return nil }
    return try? JSONDecoder().decode(PushContent.self, from: plaintext)
  }

  static func body(of push: PushContent) -> String {
    let labels = [
      "blocked": "Needs you", "error": "Error", "done": "Done", "handled": "Handled elsewhere",
    ]
    if push.state == "handled" { return labels["handled"]! }
    let message = push.message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let headline = message.isEmpty ? (labels[push.state] ?? "") : message
    return ([headline] + push.tail).joined(separator: "\n")
  }
}
