import CoreGraphics
import Foundation
import GhosttyKit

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

    func setMarkedText(_ text: String) {
        lock.withLock {
            marked = text
            draw()
        }
    }

    /// The text goes to the program as typed, in place of any marked text.
    func typed(_ text: String) {
        lock.withLock {
            marked = ""
            if let screen = readScreen() { echo.typed(text, on: screen, at: Self.now) }
            draw()
            expireLater()
        }
    }

    func deletedBackward() {
        lock.withLock {
            if let screen = readScreen() { echo.deletedBackward(on: screen, at: Self.now) }
            draw()
            expireLater()
        }
    }

    /// A key that is not text.
    func otherKey() {
        lock.withLock {
            echo.end()
            draw()
        }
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
            echo.screenChanged(screen, at: Self.now)
            draw()
        }
    }

    func reset() {
        lock.withLock {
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

    private func expireLater() {
        guard !expiryScheduled else { return }
        expiryScheduled = true
        surfaceAccess.afterPendingOutput(delay: echo.patience) { [weak self] in
            guard let self else { return }
            lock.withLock {
                self.expiryScheduled = false
                if self.echo.expire(at: Self.now) { self.expireLater() }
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
                PredictedEcho.Screen(row: $0.row, columns: $0.columns, beforeCursor: $0.textBeforeCursor())
            }
        } ?? nil
    }

    private static var now: TimeInterval {
        ProcessInfo.processInfo.systemUptime
    }
}
