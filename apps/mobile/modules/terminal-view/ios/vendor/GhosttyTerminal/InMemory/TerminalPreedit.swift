import CoreGraphics
import Foundation
import GhosttyKit

/// Typed text that waits on this device until its line is sent.
public enum TerminalHeldInput: Sendable {
    /// Goes behind what already waits.
    case typed(String)
    /// Takes this back from the end of what waits.
    case deleted(String)
    /// Send what waits now. Any other input sends it too, in front of itself.
    case release
}

/// The text Ghostty draws at the cursor without it being on the screen yet: predicted echo, then the IME's marked text.
///
/// Keys arrive on the main thread and output on the session's queue; the lock keeps what is drawn in step with both.
final class TerminalPreedit: @unchecked Sendable {
    private let lock = NSLock()
    private let surfaceAccess: InMemoryTerminalSurfaceAccess
    private var echo = PredictedEcho()
    private var boundary = TerminalOutputBoundary()
    private var marked = ""
    private var drawn = ""
    private var expiryScheduled = false
    private var drawnCursor: CGRect?
    private var cursorHandler: (@Sendable (CGRect?) -> Void)?
    private var heldHandler: (@Sendable (TerminalHeldInput) -> Void)?

    init(surfaceAccess: InMemoryTerminalSurfaceAccess) {
        self.surfaceAccess = surfaceAccess
    }

    /// Cells between the cursor and the marked text.
    var predictedCells: Int {
        lock.withLock { PredictedEcho.width(echo.text) }
    }

    /// Ghostty leaves out its cursor while it draws this text, but keys that only wait for their echo still have one.
    /// Gets the cell behind them in view points, or nil when Ghostty draws the cursor. Called on any thread.
    func onPredictedCursor(_ handler: @escaping @Sendable (CGRect?) -> Void) {
        lock.withLock { cursorHandler = handler }
    }

    /// Called on any thread. Nothing waits without a handler.
    func onHeldInput(_ handler: @escaping @Sendable (TerminalHeldInput) -> Void) {
        lock.withLock { heldHandler = handler }
    }

    /// Whether a shell reads the keys, so that a line may wait until it is sent.
    func setHoldsLines(_ holds: Bool) {
        lock.withLock {
            echo.holdsLines = holds && heldHandler != nil
            if !echo.holdsLines { release() }
        }
    }

    func releaseHeldInput() {
        lock.withLock { release() }
    }

    func setMarkedText(_ text: String) {
        lock.withLock {
            marked = text
            draw()
        }
    }

    /// The text goes to the program as typed, in place of any marked text. Returns whether it waits here instead: then
    /// the caller must not send it.
    func typed(_ text: String) -> Bool {
        lock.withLock {
            marked = ""
            let held = readScreen().map { echo.typed(text, on: $0, at: Self.now) } ?? false
            if held { heldHandler?(.typed(text)) }
            draw()
            expireLater()
            return held
        }
    }

    /// Returns whether it took back a character that was not sent yet: then the caller must not send the key.
    func deletedBackward() -> Bool {
        lock.withLock {
            let deleted = readScreen().flatMap { echo.deletedBackward(on: $0, at: Self.now) }
            if let deleted { heldHandler?(.deleted(String(deleted))) }
            draw()
            expireLater()
            return deleted != nil
        }
    }

    /// A key that is not text.
    func otherKey(enter: Bool = false) {
        lock.withLock {
            echo.end(enter: enter, at: Self.now)
            draw()
            expireLater()
        }
    }

    /// The host sent a key by itself. What was typed until this call reached the main thread goes after it.
    func hostSentKey(enter: Bool) {
        otherKey(enter: enter)
        lock.withLock { heldHandler?(.release) }
    }

    /// Whether output that is about to be written must reach the screen together with the change it makes to the
    /// prediction. Call it for all output, in order.
    func shouldHoldFrame(for output: Data) -> Bool {
        lock.withLock { boundary.take(output) && !echo.text.isEmpty }
    }

    /// Call on the session's queue right after output was parsed, so both reach the same frame.
    func outputParsed() {
        lock.withLock {
            guard let screen = readScreen() else { return }
            let held = echo.isHolding
            echo.screenChanged(screen, at: Self.now)
            if held, !echo.isHolding { released() }
            draw()
        }
    }

    func reset() {
        lock.withLock {
            if echo.isHolding { heldHandler?(.release) }
            echo.reset()
            boundary = TerminalOutputBoundary()
            marked = ""
            drawn = ""
            if drawnCursor != nil {
                drawnCursor = nil
                cursorHandler?(nil)
            }
        }
    }

    private func release() {
        guard echo.isHolding else { return }
        echo.release(at: Self.now)
        released()
    }

    private func released() {
        heldHandler?(.release)
        expireLater()
    }

    private func expireLater() {
        guard !expiryScheduled else { return }
        expiryScheduled = true
        surfaceAccess.afterPendingOutput(delay: echo.patience) { [weak self] in
            guard let self else { return }
            lock.withLock {
                self.expiryScheduled = false
                if self.echo.expire(at: Self.now) { self.expireLater() }
                // A key without bytes, such as a shortcut of the app, may have ended the line: nothing else sends it.
                else if !self.echo.isHolding { self.heldHandler?(.release) }
                self.draw()
            }
        }
    }

    private func draw() {
        let cursor = predictedCursor()
        if cursor != drawnCursor {
            drawnCursor = cursor
            cursorHandler?(cursor)
        }
        let text = echo.text + marked
        guard text != drawn else { return }
        let applied: Void? = surfaceAccess.withCurrentSurface { surface in
            text.withCString { ghostty_surface_preedit(surface, $0, UInt(text.utf8.count)) }
        }
        if applied != nil { drawn = text }
    }

    private func predictedCursor() -> CGRect? {
        guard marked.isEmpty, !echo.text.isEmpty else { return nil }
        return surfaceAccess.withCurrentSurface { surface in
            TerminalCursorRow(on: surface)?.cell(after: PredictedEcho.width(echo.text))
        } ?? nil
    }

    private func readScreen() -> PredictedEcho.Screen? {
        surfaceAccess.withCurrentSurface { surface in
            TerminalCursorRow(on: surface).map {
                PredictedEcho.Screen(row: $0.row, columns: $0.columns, beforeCursor: $0.textBeforeCursor(),
                                     afterCursor: $0.textAfterCursor())
            }
        } ?? nil
    }

    private static var now: TimeInterval {
        ProcessInfo.processInfo.systemUptime
    }
}
