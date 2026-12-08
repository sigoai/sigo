import ActivityKit
import Foundation

// Attributes for the Lock Screen Live Activity. Compiled separately by the main app (modules/live-activity) and Widget Extension (plugins/live-activity);
// both copies must be byte-for-byte identical (checked by src/live-activity.test.ts): push-to-start's attributes-type
// matches by struct name. Fields match LiveActivityState in @sigo/notifications/contract.
struct SigoActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    /// Number of computers summarized.
    var computers: Int
    var waiting: Int
    var working: Int
    var doneToday: Int
    /// Ciphertext for the front item needing attention (AES-256-GCM, iv | ciphertext | tag, base64); nil when none.
    var front: String?
  }

  /// Account-level installation ID: associated data used when decrypting the front item.
  var installation: String
}
