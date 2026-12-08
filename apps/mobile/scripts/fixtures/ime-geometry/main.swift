// Compiled together with TerminalIMEGeometry.swift from the expo-libghostty patch to print JSON for fixed cases,
// which ime-geometry.test.mjs compares against hand-calculated expected values.
#if canImport(CoreGraphics)
    import CoreGraphics
#endif
import Foundation

// Cursor at column 3, row 2 with 8x16pt cells. Ghostty's ime point: x is the horizontal midpoint of the cell
// (3*8+4=28), y is the bottom edge of the cell (3*16=48), and width is the preedit string width not yet divided by scale (3x pixels here).
func geometry(_ marked: String, ghosttyWidth: Double = 0) -> TerminalIMEGeometry {
    TerminalIMEGeometry(
        imePoint: CGRect(x: 28, y: 48, width: ghosttyWidth, height: 16),
        cellWidth: 8,
        markedText: marked
    )
}

func json(_ rect: CGRect) -> [Double] {
    [Double(rect.minX), Double(rect.minY), Double(rect.width), Double(rect.height)]
}

let geometryCases: [String: Any] = [
    "emptyCaret": json(geometry("").caretRect(at: 0)),
    "asciiCaretEnd": json(geometry("ni", ghosttyWidth: 48).caretRect(at: 2)),
    "wideCaretMiddle": json(geometry("你好", ghosttyWidth: 96).caretRect(at: 1)),
    "wideCaretEnd": json(geometry("你好", ghosttyWidth: 96).caretRect(at: 2)),
    "mixedCaretEnd": json(geometry("ni你", ghosttyWidth: 96).caretRect(at: 3)),
    "emojiCaretEnd": json(geometry("👍", ghosttyWidth: 48).caretRect(at: 2)),
    "wideMarkedRect": json(
        geometry("你好", ghosttyWidth: 96).rect(for: NSRange(location: 0, length: 2), minimumWidth: 2)
    ),
    "wideSecondCharRect": json(
        geometry("你好", ghosttyWidth: 96).rect(for: NSRange(location: 1, length: 1), minimumWidth: 2)
    ),
    "emptyRangeRect": json(
        geometry("ni", ghosttyWidth: 48).rect(for: NSRange(location: 1, length: 0), minimumWidth: 2)
    ),
    "indexInsideSecondWide": geometry("你好", ghosttyWidth: 96).utf16Index(atX: 45),
    "indexBeforeFirst": geometry("你好", ghosttyWidth: 96).utf16Index(atX: 10),
    "indexPastEnd": geometry("你好", ghosttyWidth: 96).utf16Index(atX: 200),
    "indexAfterEmoji": geometry("👍a", ghosttyWidth: 72).utf16Index(atX: 41),
]

// Whether hardware keyboard key presses should be deferred to the system input method (such as Chinese Pinyin composing IMEs).
func route(_ language: String?, marked: Bool, _ characters: String, control: Bool = false, command: Bool = false) -> Bool {
    TerminalIMEKeyRouting.shouldDeferToInputMethod(
        language: language,
        hasMarkedText: marked,
        characters: characters,
        control: control,
        command: command
    )
}

let routing: [String: Bool] = [
    "pinyinLetter": route("zh-Hans", marked: false, "n"),
    "pinyinShiftLetter": route("zh-Hans", marked: false, "N"),
    "pinyinReturnIdle": route("zh-Hans", marked: false, "\r"),
    "pinyinDigitIdle": route("zh-Hans", marked: false, "1"),
    "pinyinSpaceComposing": route("zh-Hans", marked: true, " "),
    "pinyinBackspaceComposing": route("zh-Hans", marked: true, ""),
    "pinyinControlLetter": route("zh-Hans", marked: false, "c", control: true),
    "pinyinCommandComposing": route("zh-Hans", marked: true, "v", command: true),
    "japaneseLetter": route("ja-JP", marked: false, "k"),
    "koreanLetter": route("ko-KR", marked: false, "g"),
    "englishLetter": route("en-US", marked: false, "n"),
    "unknownLanguage": route(nil, marked: false, "n"),
]

var cases = geometryCases
cases["routing"] = routing

let data = try JSONSerialization.data(withJSONObject: cases, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
