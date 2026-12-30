import ExpoModulesCore
import GhosttyTerminal
import UIKit

// Ghostty-backed terminal view. The JS side owns transport and session
// lifecycle; this view only renders bytes pushed via `write` and reports
// user input / grid resizes back through events.
private final class ObserveTerminalView: TerminalView {
  var readOnly = false {
    didSet {
      if readOnly { resignFirstResponder() }
      gestureRecognizers?.filter { $0 is UIPinchGestureRecognizer }
        .forEach { $0.isEnabled = !readOnly }
    }
  }

  override var canBecomeFirstResponder: Bool {
    !readOnly && super.canBecomeFirstResponder
  }

  /// Without the keyboard nothing finishes the line that waits.
  var onKeyboardGone: (() -> Void)?

  override func resignFirstResponder() -> Bool {
    onKeyboardGone?()
    return super.resignFirstResponder()
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    isInsideTerminal(point)
  }
}

private extension UIView {
  /// The page keeps a margin beside the text. A thumb at the edge of the screen scrolls all the same.
  func isInsideTerminal(_ point: CGPoint) -> Bool {
    bounds.insetBy(dx: -16, dy: 0).contains(point)
  }
}

class ExpoLibghosttyView: ExpoView, TerminalSurfaceTextSelectionRequestDelegate, TerminalSurfaceScrollDelegate {
  private let terminalView = ObserveTerminalView(frame: .zero)
  private let predictedCursor = UIView()
  var readOnly: Bool {
    get { terminalView.readOnly }
    set { terminalView.readOnly = newValue }
  }
  private var session: InMemoryTerminalSession?
  var allowTerminalReplies = false {
    didSet {
      session?.setTerminalReplies(allowTerminalReplies)
    }
  }

  /// Whether a shell reads the keys: at a slow connection its line then waits here until it is sent.
  func setHoldsLines(_ holds: Bool) {
    session?.setHoldsLines(holds)
  }

  /// Sigo's key bar sent a key, together with what waited.
  func hostSentKey(enter: Bool) {
    session?.hostSentKey(enter: enter)
  }

  /// Base font size in points. Nil uses Ghostty's default of 14. Set it before
  /// mounting because rebuilding the surface resets the grid. Pinch-to-zoom
  /// steps from this value.
  var fontSize: Float? {
    didSet {
      guard fontSize != oldValue, let session else { return }
      terminalView.configuration = TerminalSurfaceOptions(
        backend: .inMemory(session),
        fontSize: fontSize
      )
    }
  }

  /// Theme colors, applied through the shared controller's Ghostty config,
  /// on iOS the theme is app-wide (every terminal view of the controller),
  /// unlike Android's per-view application. Colors accept ghostty config
  /// syntax; nil clears back to the defaults.
  func applyTheme(_ theme: TerminalThemeRecord?) {
    var config = TerminalConfiguration().windowPaddingX(0).windowPaddingY(0)
    // Half, the default, leaves the dim lines of an agent too light to read on a light ground.
    config = config.custom("faint-opacity", "0.7")
    // A program that draws for the light computer puts light grounds under the light text of a dark phone, or the other
    // way round. Low enough to leave the grays that programs choose alone.
    config = config.minimumContrast(1.6)
    if let theme {
      if let value = theme.background { config = config.background(value) }
      if let value = theme.foreground { config = config.foreground(value) }
      if let value = theme.cursorColor { config = config.cursorColor(value) }
      if let value = theme.selectionBackground { config = config.selectionBackground(value) }
      if let value = theme.selectionForeground { config = config.selectionForeground(value) }
      if let palette = theme.palette {
        for (index, color) in palette.enumerated() where index < 256 {
          if let color { config = config.palette(index, color: color) }
        }
      }
    }
    predictedCursor.backgroundColor = (theme?.cursorColor ?? theme?.foreground).flatMap(UIColor.init(hex:)) ?? .white
    _ = TerminalController.shared.setTheme(TerminalTheme(light: config, dark: config))
  }

  private var applyingModifiers = false

  /// Ctrl and Alt locked on Sigo's key bar. The next key typed here carries
  /// them, also when an IME would only have composed it, and
  /// `onModifiersUsed` tells the host that the lock is spent.
  func setModifiers(_ modifiers: TerminalModifiersRecord?) {
    applyingModifiers = true
    terminalView.resetStickyModifiers()
    if modifiers?.ctrl == true { terminalView.toggleStickyModifier(.ctrl) }
    if modifiers?.alt == true { terminalView.toggleStickyModifier(.alt) }
    applyingModifiers = false
  }

  let onModifiersUsed = EventDispatcher()
  let onInput = EventDispatcher()
  let onHeldInput = EventDispatcher()
  let onResize = EventDispatcher()
  let onTextSelection = EventDispatcher()
  let onTerminalModes = EventDispatcher()
  let onContentRows = EventDispatcher()
  let onScrolledUp = EventDispatcher()
  private var scrolledUp = false
  private var reportedContentRows: Int?
  private var reportedInputModes: UInt32?

  /// Report screen and input mode changes after each write. The first report
  /// after mount is always sent, so the host learns the state of a replay.
  private func reportInputModes(_ modes: UInt32?) {
    guard let modes, modes != reportedInputModes else { return }
    reportedInputModes = modes
    onTerminalModes([
      "alternateScreen": modes & 1 != 0,
      "bracketedPaste": modes & 2 != 0,
      "applicationCursorKeys": modes & 4 != 0,
      "kittyKeyboardFlags": Int((modes >> 8) & 0xff),
    ])
  }

  func terminalDidRequestTextSelection(_ request: TerminalTextSelectionRequest) {
    onTextSelection(["text": request.text])
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    isInsideTerminal(point)
  }

  func terminalDidScroll(rowsBelow: UInt64) {
    guard scrolledUp != (rowsBelow > 0) else { return }
    scrolledUp = rowsBelow > 0
    onScrolledUp(["scrolledUp": scrolledUp])
  }

  func scrollToEnd() {
    terminalView.performBindingAction("scroll_to_bottom")
  }

  /// Whether a drag may go on to a full-screen program, which this device then controls.
  var scrollsProgram: Bool {
    get { terminalView.scrollsProgram }
    set { terminalView.scrollsProgram = newValue }
  }

  func viewportText() -> String {
    session?.readViewportText() ?? ""
  }

  /// The parser's grid, which can lag behind the size that `onResize` reports.
  func parserGrid() -> [String: Int]? {
    session?.parserGrid().map { ["cols": $0.columns, "rows": $0.rows] }
  }

  func focusObservedInput() -> Bool {
    terminalView.becomeFirstResponder()
  }

  func blurObservedInput() {
    _ = terminalView.resignFirstResponder()
  }

  // Launch with `-SigoTerminalDebugLog YES` to enable IME and input diagnostics.
  // View NSLog output with `log stream --predicate 'eventMessage CONTAINS "[GhosttyTerminal]"'`.
  private static let debugLogSetup: Void = {
    guard UserDefaults.standard.bool(forKey: "SigoTerminalDebugLog") else { return }
    TerminalDebugLog.categories = [.ime, .input]
    TerminalDebugLog.sink = { message in NSLog("%@", message) }
    TerminalDebugLog.isEnabled = true
  }()

  required init(appContext: AppContext? = nil) {
    _ = Self.debugLogSetup
    super.init(appContext: appContext)
    clipsToBounds = true
    // Sigo draws its own key bar; the bundled one would sit under it.
    terminalView.inputAccessoryItems = []
    terminalView.setStickyModifierChangeHandler { [weak self] in
      guard let self, !self.applyingModifiers, !self.terminalView.hasActiveStickyModifiers else { return }
      self.onModifiersUsed()
    }
    // Long press selects text whether or not the terminal takes keys.
    terminalView.delegate = self

    let session = InMemoryTerminalSession(
      write: { [weak self] data in
        DispatchQueue.main.async { [weak self] in
          // Without the keyboard only a drag writes, for the program to scroll.
          guard let self, !self.readOnly || self.scrollsProgram else { return }
          self.onInput([
            "data": data.base64EncodedString(),
            "text": String(decoding: data, as: UTF8.self),
            "scroll": self.readOnly,
          ])
        }
      },
      resize: { [weak self] viewport in
        DispatchQueue.main.async { [weak self] in
          guard let self else { return }
          let scale = self.terminalView.contentScaleFactor
          self.onResize([
            "cols": viewport.columns, "rows": viewport.rows,
            "cellWidth": CGFloat(viewport.cellWidthPixels) / scale,
            "cellHeight": CGFloat(viewport.cellHeightPixels) / scale,
            "pixel": 1 / scale,
          ])
        }
      }
    )
    self.session = session
    session.onHeldInput { [weak self] input in
      DispatchQueue.main.async { [weak self] in
        switch input {
        case let .typed(text): self?.onHeldInput(["kind": "typed", "text": text])
        case let .deleted(text): self?.onHeldInput(["kind": "deleted", "text": text])
        case .release: self?.onHeldInput(["kind": "release", "text": ""])
        }
      }
    }
    terminalView.onKeyboardGone = { [weak session] in session?.releaseHeldInput() }
    // Without a controller the coordinator never builds a surface
    // ("surface rebuild skipped: missing controller").
    terminalView.controller = TerminalController.shared
    terminalView.configuration = TerminalSurfaceOptions(backend: .inMemory(session))
    terminalView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(terminalView)
    predictedCursor.isHidden = true
    predictedCursor.isUserInteractionEnabled = false
    addSubview(predictedCursor)
    session.onPredictedCursor { [weak self] cell in
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.predictedCursor.isHidden = cell == nil
        if let cell { self.predictedCursor.frame = cell }
      }
    }
  }

  /// React unmounted the view, unless the same mount transaction gives it a new
  /// parent. A page pushed over the terminal keeps the parent. UIKit can hold
  /// on to the last keyboard owner, so do not wait for deinit to free the surface.
  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    guard superview == nil else {
      terminalView.controller = TerminalController.shared
      return
    }
    DispatchQueue.main.async { [weak self] in
      guard let self, self.superview == nil else { return }
      self.terminalView.controller = nil
    }
  }

  /// Feed PTY output (terminal.output on the wire) into the grid.
  func write(_ data: Data, completion: @escaping @Sendable () -> Void) {
    guard let session else {
      completion()
      return
    }
    session.setTerminalReplies(allowTerminalReplies)
    session.receive(data)
    session.readInputModes { [weak self] modes in
      DispatchQueue.main.async { [weak self] in
        self?.reportInputModes(modes)
        completion()
      }
    }
    session.readContentRows { [weak self] rows in
      DispatchQueue.main.async { [weak self] in
        guard let self, let rows, rows != self.reportedContentRows else { return }
        self.reportedContentRows = rows
        self.onContentRows(["rows": rows])
      }
    }
  }

  /// Feed PTY output as UTF-8 text, for string-based wires.
  func write(_ text: String) {
    session?.receive(text)
  }

  /// Mark the underlying PTY as exited (terminal.exit on the wire).
  func finish(exitCode: UInt32) {
    session?.finish(exitCode: exitCode, runtimeMilliseconds: 0)
  }
}

private extension UIColor {
  /// `#rrggbb`, the form in which the theme comes from Sigo's design tokens.
  convenience init?(hex: String) {
    guard hex.count == 7, hex.first == "#", let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
    self.init(
      red: CGFloat(value >> 16 & 0xff) / 255,
      green: CGFloat(value >> 8 & 0xff) / 255,
      blue: CGFloat(value & 0xff) / 255,
      alpha: 1
    )
  }
}
