import ActivityKit
import ExpoModulesCore
import Foundation

// Lock Screen Live Activity (ADR-0007, SIGO-82): Live Activities are started and updated by the server gateway via APNs push-to-start.
// The app does only three things: hand the push-to-start token and each Live Activity update token to JS (to register with the Service),
// notify JS when a Live Activity ends, and write the display key into an App Group file so the Widget Extension can decrypt the front item.
// The Widget cannot read the Keychain during rendering (SIGO-73 physical device: -25291), so the display key must live in an App Group file.

private let appGroup = "group.sh.sigo.app"
/// Matches the filename read by plugins/live-activity/SigoLiveActivityWidget.swift.
private let keyFile = "live-activity-key.json"

internal final class LiveActivityException: GenericException<String> {
  override var reason: String {
    "Live activity operation failed: \(param)"
  }
}

private func hex(_ data: Data) -> String {
  data.map { String(format: "%02x", $0) }.joined()
}

public final class LiveActivityModule: Module {
  private var observing = false
  private var tasks: [Task<Void, Never>] = []
  /// Live Activities whose update tokens are already being observed, avoiding duplicate subscriptions from activityUpdates and activities.
  private var watched = Set<String>()

  public func definition() -> ModuleDefinition {
    Name("SigoLiveActivity")

    Events("onPushToStartToken", "onActivityToken", "onActivityEnded")

    /// push-to-start requires iOS 17.2; also unsupported when the user disables Live Activities in Settings.
    Function("isSupported") { () -> Bool in
      guard #available(iOS 17.2, *) else { return false }
      return ActivityAuthorizationInfo().areActivitiesEnabled
    }

    /// The aps-environment from this build's signature: tokens are valid only for the matching APNs host.
    Function("apnsEnvironment") { () -> String in
      Self.apnsEnvironment()
    }

    /// Write the display key to the App Group file (readable after first unlock) so the Widget can decrypt even while locked.
    AsyncFunction("writeDisplayKey") { (installation: String, key: String) in
      guard let raw = Data(base64Encoded: key), raw.count == 32 else {
        throw LiveActivityException("invalid key")
      }
      guard
        let container = FileManager.default.containerURL(
          forSecurityApplicationGroupIdentifier: appGroup)
      else { throw LiveActivityException("missing app group") }
      let data = try JSONSerialization.data(withJSONObject: [
        "installation": installation, "key": key,
      ])
      try data.write(
        to: container.appendingPathComponent(keyFile),
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// Current push-to-start token (hex); nil if the system has not issued one yet.
    Function("pushToStartToken") { () -> String? in
      guard #available(iOS 17.2, *) else { return nil }
      return Activity<SigoActivityAttributes>.pushToStartToken.map(hex)
    }

    /// Start observing tokens and Live Activity lifecycle; repeated calls do not duplicate observers.
    /// Cannot be named startObserving: that name is reserved by Expo's event system, which invokes it with an event name from addListener.
    Function("observeTokens") {
      self.observeTokens()
    }

    /// Immediately end all Sigo Live Activities on this device: cleans up from the app when the gateway has ended or counts reached zero without an update token to send end.
    AsyncFunction("endActivities") { () async in
      guard #available(iOS 17.2, *) else { return }
      for activity in Activity<SigoActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }

    OnDestroy {
      self.tasks.forEach { $0.cancel() }
    }
  }

  private func observeTokens() {
    guard #available(iOS 17.2, *), !observing else { return }
    observing = true
    tasks.append(
      Task { [weak self] in
        for await token in Activity<SigoActivityAttributes>.pushToStartTokenUpdates {
          self?.sendEvent("onPushToStartToken", ["token": hex(token)])
        }
      })
    tasks.append(
      Task { [weak self] in
        for activity in Activity<SigoActivityAttributes>.activities { self?.watch(activity) }
        for await activity in Activity<SigoActivityAttributes>.activityUpdates {
          self?.watch(activity)
        }
      })
  }

  @available(iOS 17.2, *)
  private func watch(_ activity: Activity<SigoActivityAttributes>) {
    guard !watched.contains(activity.id) else { return }
    watched.insert(activity.id)
    tasks.append(
      Task { [weak self] in
        for await token in activity.pushTokenUpdates {
          self?.sendEvent("onActivityToken", ["token": hex(token), "id": activity.id])
        }
      })
    tasks.append(
      Task { [weak self] in
        for await state in activity.activityStateUpdates
        where state == .ended || state == .dismissed {
          self?.sendEvent("onActivityEnded", ["id": activity.id])
          return
        }
      })
  }

  /// Read aps-environment from the provisioning profile: development is sandbox; no profile (App Store / TestFlight) is production.
  static func apnsEnvironment() -> String {
    #if targetEnvironment(simulator)
      return "sandbox"
    #else
      guard
        let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
        let contents = try? String(contentsOfFile: path, encoding: .isoLatin1),
        let keyRange = contents.range(of: "<key>aps-environment</key>"),
        let open = contents.range(of: "<string>", range: keyRange.upperBound..<contents.endIndex),
        let close = contents.range(of: "</string>", range: open.upperBound..<contents.endIndex)
      else { return "production" }
      return contents[open.upperBound..<close.lowerBound] == "development" ? "sandbox" : "production"
    #endif
  }
}
