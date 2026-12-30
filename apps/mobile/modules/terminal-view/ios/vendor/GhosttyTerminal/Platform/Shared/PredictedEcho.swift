import Foundation

/// Typed text drawn before the program echoes it, so a slow connection does not delay typing.
///
/// A prediction is only shown on a line where the program already echoed a character as typed: password prompts and
/// modal editors never get there. Every prediction is checked against the screen, and Enter or any other key ends the
/// line. This type holds no clock and no surface: callers pass both in.
///
/// At a slow shell prompt the rest of such a line can also wait on this device (`held`), so a line takes one trip instead
/// of one for each key. Whatever is not plain typing at the end of the line releases it.
struct PredictedEcho {
    /// The cursor's row and what is on it.
    struct Screen {
        var row: Int
        var columns: Int
        /// The row's text left of the cursor, one character per cluster, padded with spaces up to the cursor.
        var beforeCursor: String
        /// The row's text from the cursor on, without the blanks at its end.
        var afterCursor = ""
    }

    /// What the line reads after one key, counted from where typing began.
    private struct Step {
        var text: String
        var typedAt: TimeInterval
    }

    private struct Line {
        /// The row's text before the typed part. Nil until the program has echoed what was typed.
        var lead: String?
        /// Where the cursor was when typing began: an echo moves it.
        var origin: Screen
        /// Steps not yet on screen; `echoed` comes before them.
        var pending: [Step]
        /// Typed after `pending` and not sent.
        var held = ""
        var echoed = ""
        var echoedRow = 0
        var echoedAt: TimeInterval = 0
        /// The screen reads `lead` and `echoed` right now, with nothing else before the cursor.
        var settled = false
        /// Enter or another key was pressed: later text belongs to the next line.
        var ended = false

        /// What the line reads once everything that was sent is on screen.
        var latest: String {
            pending.last?.text ?? echoed
        }
    }

    private static let minimumPatience: TimeInterval = 3
    private static let showAbove: TimeInterval = 0.03
    private static let hideBelow: TimeInterval = 0.02

    private var line: Line?
    /// Typed after a line that ended but is not fully on screen.
    private var ahead: [Step] = []
    private var delay: TimeInterval?
    private var slow = false
    /// Nothing but Enter came before this line. After Ctrl-R, Tab or an arrow the shell may answer every key.
    private var afterEnter = true
    /// Whether the program is a shell, which reads whole lines.
    var holdsLines = false

    /// Text to draw at the cursor.
    private(set) var text = ""

    /// Whether typed text waits on this device.
    var isHolding: Bool {
        line?.held.isEmpty == false
    }

    /// How long an unanswered key is waited for.
    var patience: TimeInterval {
        max(Self.minimumPatience, (delay ?? 0) * 3)
    }

    /// Returns whether the text waits on this device. Otherwise the caller sends it, after what waited before.
    @discardableResult
    mutating func typed(_ typed: String, on screen: Screen, at now: TimeInterval) -> Bool {
        guard !typed.isEmpty, typed.unicodeScalars.allSatisfy(Self.isPrintable) else {
            end(at: now)
            return false
        }
        if let line, line.ended {
            ahead.append(Step(text: (ahead.last?.text ?? "") + typed, typedAt: now))
            return false
        }
        if let line, canHold(line, adding: typed, on: screen) {
            self.line?.held += typed
            updateText(on: screen)
            return true
        }
        release(at: now)
        if let line, line.pending.isEmpty, !Self.reads(screen, lead: line.lead, line.echoed) {
            // Something moved the cursor since: this is a new place to type.
            self.line = nil
        }
        let step = Step(text: (line?.latest ?? "") + typed, typedAt: now)
        if line == nil {
            line = Line(origin: screen, pending: [step])
        } else {
            line?.pending.append(step)
        }
        updateText(on: screen)
        return false
    }

    /// Returns the character that was taken back before it was sent. Otherwise the caller sends the key.
    @discardableResult
    mutating func deletedBackward(on screen: Screen, at now: TimeInterval) -> Character? {
        guard let line else { return nil }
        if let last = line.held.last {
            self.line?.held.removeLast()
            updateText(on: screen)
            return last
        }
        if line.ended {
            guard let last = ahead.last, !last.text.isEmpty else {
                ahead = []
                return nil
            }
            ahead.append(Step(text: String(last.text.dropLast()), typedAt: now))
            return nil
        }
        guard !line.latest.isEmpty else {
            reset()
            return nil
        }
        self.line?.pending.append(Step(text: String(line.latest.dropLast()), typedAt: now))
        updateText(on: screen)
        return nil
    }

    /// What waited is being sent: from now on it is late like any other key.
    mutating func release(at now: TimeInterval) {
        guard let line, !line.held.isEmpty else { return }
        self.line?.pending.append(Step(text: line.latest + line.held, typedAt: now))
        self.line?.held = ""
    }

    /// Enter, a control key or anything else whose effect is not known.
    mutating func end(enter: Bool = false, at now: TimeInterval) {
        release(at: now)
        afterEnter = enter
        ahead = []
        guard let line, line.lead != nil, !line.pending.isEmpty else {
            reset()
            return
        }
        self.line?.ended = true
    }

    mutating func reset() {
        line = nil
        ahead = []
        text = ""
    }

    mutating func screenChanged(_ screen: Screen, at now: TimeInterval) {
        guard line != nil else { return }
        match(screen, at: now)
        if let line, line.ended, line.pending.isEmpty || (!line.settled && screen.row != line.echoedRow) {
            self.line = ahead.isEmpty ? nil : Line(origin: screen, pending: ahead)
            ahead = []
            match(screen, at: now)
        }
        // The program wrote something else: the text is not where the person sees it any more.
        if let line, !line.held.isEmpty, !canHold(line, adding: "", on: screen) { release(at: now) }
        updateText(on: screen)
    }

    private func canHold(_ line: Line, adding typed: String, on screen: Screen) -> Bool {
        guard holdsLines, afterEnter, slow || !line.held.isEmpty, line.settled, !line.ended,
              Self.reads(screen, lead: line.lead, line.echoed), line.latest.hasPrefix(line.echoed)
        else { return false }
        let drawn = line.latest.dropFirst(line.echoed.count) + line.held + typed
        guard Self.width(screen.beforeCursor) + Self.width(String(drawn)) < screen.columns else { return false }
        // Text behind the cursor would stay on screen under the drawn one, unless it is a suggestion that says the same.
        return screen.afterCursor.prefix(drawn.count + 1).allSatisfy { $0 == " " }
            || screen.afterCursor.hasPrefix(drawn)
    }

    /// Gives up on keys the program did not echo. Fast typing may be far ahead of a slow connection: as long as echoes
    /// keep coming, the rest is only late. Returns whether keys are still waited for.
    mutating func expire(at now: TimeInterval) -> Bool {
        guard let line, let oldest = line.pending.first else { return false }
        guard now - max(oldest.typedAt, line.echoedAt) >= patience else { return true }
        reset()
        return false
    }

    private mutating func match(_ screen: Screen, at now: TimeInterval) {
        guard var line else { return }
        if line.lead != nil, !line.ended, screen.row != line.echoedRow { line = Self.wrapped(line, on: screen) }
        defer { self.line = line }
        if let lead = line.lead {
            if let index = line.pending.lastIndex(where: { Self.reads(screen, lead: lead, $0.text) }) {
                measure(now - line.pending[index].typedAt)
                line.echoed = line.pending[index].text
                line.echoedAt = now
                line.pending.removeSubrange(...index)
                line.settled = true
            } else {
                line.settled = Self.reads(screen, lead: lead, line.echoed)
            }
            if line.settled { line.echoedRow = screen.row }
            return
        }
        guard screen.row != line.origin.row || screen.beforeCursor != line.origin.beforeCursor,
              let index = line.pending.lastIndex(where: {
                  $0.text.contains { $0 != " " } && screen.beforeCursor.hasSuffix($0.text)
              })
        else { return }
        let step = line.pending[index]
        measure(now - step.typedAt)
        line.lead = String(screen.beforeCursor.dropLast(step.text.count))
        line.echoed = step.text
        line.echoedAt = now
        line.echoedRow = screen.row
        line.pending.removeSubrange(...index)
        line.settled = true
    }

    /// The program broke the typed text into the next row: what follows is counted from the start of that row. It may
    /// indent or frame the row, but has no other words on it.
    private static func wrapped(_ line: Line, on screen: Screen) -> Line {
        // The whole line may just have moved.
        let texts = [line.echoed] + line.pending.map(\.text)
        guard !texts.contains(where: { reads(screen, lead: line.lead, $0) }) else { return line }
        for step in line.pending.reversed() {
            let tail = commonTail(screen.beforeCursor, step.text)
            let rowLead = screen.beforeCursor.dropLast(tail)
            guard tail > 0, tail < step.text.count, !rowLead.contains(where: { $0.isLetter || $0.isNumber }) else {
                continue
            }
            let above = step.text.dropLast(tail)
            var next = line
            next.lead = String(rowLead)
            next.echoed = ""
            next.pending = line.pending.compactMap { pending in
                guard pending.text.hasPrefix(above) else { return nil }
                return Step(text: String(pending.text.dropFirst(above.count)), typedAt: pending.typedAt)
            }
            return next
        }
        return line
    }

    private static func commonTail(_ one: String, _ other: String) -> Int {
        zip(one.reversed(), other.reversed()).prefix { $0 == $1 }.count
    }

    private mutating func updateText(on screen: Screen) {
        text = ""
        guard let line, slow || !line.held.isEmpty, line.settled, line.latest.hasPrefix(line.echoed) else { return }
        // The last column is where the program decides how to wrap: what does not fit before it waits for its echo.
        var room = screen.columns - 1 - Self.width(screen.beforeCursor)
        text = String((line.latest + line.held).dropFirst(line.echoed.count).prefix {
            room -= TerminalIMEGeometry.displayWidth(of: $0)
            return room >= 0
        })
    }

    /// Fast connections show the echo itself: a prediction would only flash its underline.
    private mutating func measure(_ sample: TimeInterval) {
        let smoothed = delay.map { $0 * 0.75 + sample * 0.25 } ?? sample
        delay = smoothed
        if smoothed > Self.showAbove { slow = true }
        if smoothed < Self.hideBelow { slow = false }
    }

    private static func reads(_ screen: Screen, lead: String?, _ typed: String) -> Bool {
        guard let lead else { return false }
        return screen.beforeCursor == lead + typed
    }

    static func width(_ text: String) -> Int {
        text.reduce(0) { $0 + TerminalIMEGeometry.displayWidth(of: $1) }
    }

    private static func isPrintable(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.generalCategory != .control
    }
}
