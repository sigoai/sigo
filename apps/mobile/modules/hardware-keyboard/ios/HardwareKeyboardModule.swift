import ExpoModulesCore
import GameController

/// Whether a hardware keyboard is attached (SIGO-719). The terminal page switches a pane to Direct typing while one
/// is attached and back when it detaches (decisions 0128 section 3, 0129 section 5). `GCKeyboard.coalesced` is the
/// system's view of every connected keyboard (Bluetooth, Smart Keyboard, USB, Simulator hardware keyboard).
public final class HardwareKeyboardModule: Module {
  private var observers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("SigoHardwareKeyboard")
    Events("onChange")

    Function("isConnected") { () -> Bool in
      GCKeyboard.coalesced != nil
    }

    OnStartObserving {
      let center = NotificationCenter.default
      let report: (Notification) -> Void = { [weak self] _ in
        self?.sendEvent("onChange", ["connected": GCKeyboard.coalesced != nil])
      }
      self.observers = [
        center.addObserver(forName: .GCKeyboardDidConnect, object: nil, queue: .main, using: report),
        center.addObserver(forName: .GCKeyboardDidDisconnect, object: nil, queue: .main, using: report),
      ]
    }

    OnStopObserving {
      for observer in self.observers {
        NotificationCenter.default.removeObserver(observer)
      }
      self.observers = []
    }
  }
}
