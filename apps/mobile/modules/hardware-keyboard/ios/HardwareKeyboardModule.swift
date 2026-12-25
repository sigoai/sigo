import ExpoModulesCore
import GameController

/// Whether a hardware keyboard is attached (SIGO-719). The terminal page switches a pane to Direct typing while one
/// is attached and back when it detaches (decisions 0128 section 3, 0129 section 5). `GCKeyboard.coalesced` is the
/// system's view of every connected keyboard (Bluetooth, Smart Keyboard, USB, Simulator hardware keyboard).
/// While Chat asks something, its number keys choose an answer (rule A6), whatever has the focus.
public final class HardwareKeyboardModule: Module {
  private var observers: [NSObjectProtocol] = []
  private var keyboardObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("SigoHardwareKeyboard")
    Events("onChange", "onDigit")

    Function("isConnected") { () -> Bool in
      GCKeyboard.coalesced != nil
    }

    OnStartObserving("onChange") {
      let center = NotificationCenter.default
      let report: (Notification) -> Void = { [weak self] _ in
        self?.sendEvent("onChange", ["connected": GCKeyboard.coalesced != nil])
      }
      self.observers = [
        center.addObserver(forName: .GCKeyboardDidConnect, object: nil, queue: .main, using: report),
        center.addObserver(forName: .GCKeyboardDidDisconnect, object: nil, queue: .main, using: report),
      ]
    }

    OnStopObserving("onChange") {
      for observer in self.observers {
        NotificationCenter.default.removeObserver(observer)
      }
      self.observers = []
    }

    OnStartObserving("onDigit") {
      let center = NotificationCenter.default
      self.keyboardObserver = center.addObserver(
        forName: .GCKeyboardDidConnect, object: nil, queue: .main
      ) { [weak self] _ in self?.readDigits() }
      DispatchQueue.main.async { [weak self] in self?.readDigits() }
    }

    OnStopObserving("onDigit") {
      if let keyboardObserver = self.keyboardObserver {
        NotificationCenter.default.removeObserver(keyboardObserver)
      }
      self.keyboardObserver = nil
      DispatchQueue.main.async { GCKeyboard.coalesced?.keyboardInput?.keyChangedHandler = nil }
    }
  }

  private func readDigits() {
    // Observing can have stopped before this runs.
    guard keyboardObserver != nil else { return }
    GCKeyboard.coalesced?.keyboardInput?.keyChangedHandler = { [weak self] input, _, code, pressed in
      let commands: [GCKeyCode] = [.leftGUI, .rightGUI, .leftControl, .rightControl, .leftAlt, .rightAlt]
      guard pressed, let index = Self.digits.firstIndex(of: code),
        !commands.contains(where: { input.button(forKeyCode: $0)?.isPressed == true })
      else { return }
      self?.sendEvent("onDigit", ["digit": index + 1])
    }
  }

  private static let digits: [GCKeyCode] = [
    .one, .two, .three, .four, .five, .six, .seven, .eight, .nine,
  ]
}
