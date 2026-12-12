#if canImport(CoreGraphics)
    import CoreGraphics
#endif
import Foundation

/// Converts Ghostty's IME point to UITextInput rectangles in view points.
///
/// Ghostty reports x at the cursor cell's horizontal center and y at its bottom
/// edge. Height is one cell. Width is the entire preedit in unscaled pixels.
/// Convert UTF-16 offsets to terminal cells before multiplying by cell width,
/// since Ghostty draws wide characters across two cells.
struct TerminalIMEGeometry {
    /// Origin and size of the cursor cell where preedit starts.
    let cursorCell: CGRect
    private let markedText: String

    init(imePoint: CGRect, cellWidth: CGFloat, markedText: String) {
        let width = max(cellWidth, 1)
        cursorCell = CGRect(
            x: imePoint.minX - width / 2,
            y: imePoint.minY - imePoint.height,
            width: width,
            height: imePoint.height
        )
        self.markedText = markedText
    }

    /// One-cell caret rectangle at the UTF-16 offset.
    func caretRect(at utf16Index: Int) -> CGRect {
        CGRect(
            x: cursorCell.minX + CGFloat(cells(before: utf16Index)) * cursorCell.width,
            y: cursorCell.minY,
            width: cursorCell.width,
            height: cursorCell.height
        )
    }

    /// Rectangle covering the UTF-16 range, using `minimumWidth` for an empty range.
    func rect(for utf16Range: NSRange, minimumWidth: CGFloat) -> CGRect {
        let start = cells(before: utf16Range.location)
        let end = cells(before: utf16Range.location + max(utf16Range.length, 0))
        return CGRect(
            x: cursorCell.minX + CGFloat(start) * cursorCell.width,
            y: cursorCell.minY,
            width: max(CGFloat(end - start) * cursorCell.width, minimumWidth),
            height: cursorCell.height
        )
    }

    /// UTF-16 offset at the given horizontal point, clamped to the end of the string.
    func utf16Index(atX x: CGFloat) -> Int {
        let column = (x - cursorCell.minX) / cursorCell.width
        var cellsSoFar = 0
        var utf16SoFar = 0
        for character in markedText {
            let width = Self.displayWidth(of: character)
            if column < CGFloat(cellsSoFar + width) { return utf16SoFar }
            cellsSoFar += width
            utf16SoFar += character.utf16.count
        }
        return utf16SoFar
    }

    /// Number of cells up to the UTF-16 offset, rounded down to a character boundary.
    private func cells(before utf16Index: Int) -> Int {
        var cellsSoFar = 0
        var utf16SoFar = 0
        for character in markedText {
            let next = utf16SoFar + character.utf16.count
            if next > utf16Index { break }
            cellsSoFar += Self.displayWidth(of: character)
            utf16SoFar = next
        }
        return cellsSoFar
    }

    /// East Asian wide characters and emoji occupy two cells; other clusters occupy one.
    static func displayWidth(of character: Character) -> Int {
        character.unicodeScalars.contains(where: isWide) ? 2 : 1
    }

    private static func isWide(_ scalar: Unicode.Scalar) -> Bool {
        if scalar.properties.isEmojiPresentation { return true }
        switch scalar.value {
        case 0x1100 ... 0x115F, // Hangul Jamo
             0x2E80 ... 0x303E, // CJK radicals, symbols, and punctuation
             0x3041 ... 0x33FF, // Kana, Bopomofo, and CJK compatibility
             0x3400 ... 0x4DBF, // CJK Extension A
             0x4E00 ... 0x9FFF, // CJK unified ideographs
             0xA000 ... 0xA4CF, // Yi
             0xAC00 ... 0xD7A3, // Hangul syllables
             0xF900 ... 0xFAFF, // CJK compatibility ideographs
             0xFE30 ... 0xFE4F, // CJK compatibility forms
             0xFF00 ... 0xFF60, // Fullwidth ASCII
             0xFFE0 ... 0xFFE6, // Fullwidth symbols
             0x20000 ... 0x3FFFD: // CJK Extension B and later
            return true
        default:
            return false
        }
    }
}
