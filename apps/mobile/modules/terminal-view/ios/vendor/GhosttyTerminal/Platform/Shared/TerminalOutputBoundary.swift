import Foundation

/// Follows program output far enough to know where a sequence of our own may go: between two chunks, but never inside
/// an escape sequence or a character, nor while the program holds the frame itself.
struct TerminalOutputBoundary {
    private enum State {
        case ground
        case character(remaining: Int)
        case escape
        case escapeIntermediate
        case control
        case string(endsWithBell: Bool)
        case stringEscape
    }

    private var state = State.ground
    private var parameters: [UInt8] = []
    /// The program began synchronized output (DEC mode 2026) and did not end it yet.
    private var programHoldsFrame = false
    private var programTouchedFrame = false

    /// Takes the next chunk. Returns whether synchronized output may begin before it and end after it.
    mutating func take(_ chunk: Data) -> Bool {
        let startsClean = isGround && !programHoldsFrame
        programTouchedFrame = false
        for byte in chunk { step(byte) }
        return startsClean && isGround && !programTouchedFrame
    }

    private var isGround: Bool {
        if case .ground = state { true } else { false }
    }

    private mutating func step(_ byte: UInt8) {
        // CAN and SUB end any sequence.
        if byte == 0x18 || byte == 0x1A {
            state = .ground
            return
        }
        switch state {
        case .ground:
            begin(byte)
        case let .character(remaining):
            if byte & 0xC0 == 0x80 {
                state = remaining > 1 ? .character(remaining: remaining - 1) : .ground
            } else {
                begin(byte)
            }
        case .escape, .stringEscape:
            escape(byte)
        case .escapeIntermediate:
            if byte == 0x1B { state = .escape } else if byte >= 0x30 { state = .ground }
        case .control:
            switch byte {
            case 0x1B: state = .escape
            case 0x20 ... 0x3F: parameters.append(byte)
            case 0x40...: endControl(byte)
            default: break
            }
        case let .string(endsWithBell):
            if byte == 0x1B { state = .stringEscape } else if byte == 0x07, endsWithBell { state = .ground }
        }
    }

    private mutating func begin(_ byte: UInt8) {
        switch byte {
        case 0x1B: state = .escape
        case 0xC2 ... 0xDF: state = .character(remaining: 1)
        case 0xE0 ... 0xEF: state = .character(remaining: 2)
        case 0xF0 ... 0xF4: state = .character(remaining: 3)
        default: state = .ground
        }
    }

    private mutating func escape(_ byte: UInt8) {
        switch byte {
        case 0x1B: state = .escape
        case UInt8(ascii: "["):
            parameters = []
            state = .control
        case UInt8(ascii: "]"): state = .string(endsWithBell: true)
        case UInt8(ascii: "P"), UInt8(ascii: "X"), UInt8(ascii: "^"), UInt8(ascii: "_"):
            state = .string(endsWithBell: false)
        case 0x20 ... 0x2F: state = .escapeIntermediate
        default: state = .ground
        }
    }

    private mutating func endControl(_ final: UInt8) {
        state = .ground
        guard final == UInt8(ascii: "h") || final == UInt8(ascii: "l"), parameters.first == UInt8(ascii: "?"),
              parameters.dropFirst().split(separator: UInt8(ascii: ";")).contains(where: { $0.elementsEqual("2026".utf8) })
        else { return }
        programTouchedFrame = true
        programHoldsFrame = final == UInt8(ascii: "h")
    }
}
