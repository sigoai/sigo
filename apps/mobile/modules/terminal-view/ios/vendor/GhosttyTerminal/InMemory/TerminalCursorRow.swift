import CoreGraphics
import Foundation
import GhosttyKit

/// Where the cursor is on the active screen, and the text around it. Use it only while the surface is held.
struct TerminalCursorRow {
    let row: Int
    let columns: Int
    private let column: Int
    private let rows: Int
    private let cellSize: CGSize
    private let surface: ghostty_surface_t

    init?(on surface: ghostty_surface_t) {
        let size = ghostty_surface_size(surface)
        var x = 0.0, y = 0.0, width = 0.0, height = 0.0
        ghostty_surface_ime_point(surface, &x, &y, &width, &height)
        guard size.cell_width_px > 0, size.cell_height_px > 0, size.columns > 0, size.rows > 0, height > 0 else {
            return nil
        }
        // The point is in view points, at the middle of the cursor cell's bottom edge; its height is one cell.
        let cellWidth = Double(size.cell_width_px) * height / Double(size.cell_height_px)
        self.surface = surface
        cellSize = CGSize(width: cellWidth, height: height)
        columns = Int(size.columns)
        rows = Int(size.rows)
        column = min(max(Int(x / cellWidth), 0), columns - 1)
        row = min(max(Int((y / height).rounded()) - 1, 0), rows - 1)
    }

    /// The cell that many columns behind the cursor, in view points.
    func cell(after cells: Int) -> CGRect {
        CGRect(
            x: CGFloat(column + cells) * cellSize.width,
            y: CGFloat(row) * cellSize.height,
            width: cellSize.width,
            height: cellSize.height
        )
    }

    /// Padded with spaces up to the cursor.
    func textBeforeCursor() -> String {
        guard column > 0 else { return "" }
        let text = read(from: (0, row), to: (column - 1, row))
        return text + String(repeating: " ", count: max(column - PredictedEcho.width(text), 0))
    }

    /// Without the blank cells at the end.
    func textAfterCursor() -> String {
        read(from: (column, row), to: (columns - 1, row))
    }

    func contentRows() -> Int {
        guard row + 1 < rows else { return rows }
        let below = read(from: (0, row + 1), to: (columns - 1, rows - 1)).split(
            separator: "\n",
            omittingEmptySubsequences: false
        )
        let used = below.lastIndex { $0.contains { !$0.isWhitespace } }.map { $0 + 1 } ?? 0
        return min(row + 1 + used, rows)
    }

    /// Ghostty leaves out blank cells at the end.
    private func read(from start: (column: Int, row: Int), to end: (column: Int, row: Int)) -> String {
        func point(_ cell: (column: Int, row: Int)) -> ghostty_point_s {
            ghostty_point_s(
                tag: GHOSTTY_POINT_ACTIVE,
                coord: GHOSTTY_POINT_COORD_EXACT,
                x: UInt32(cell.column),
                y: UInt32(cell.row)
            )
        }
        var out = ghostty_text_s()
        let selection = ghostty_selection_s(top_left: point(start), bottom_right: point(end), rectangle: false)
        guard ghostty_surface_read_text(surface, selection, &out) else { return "" }
        defer { ghostty_surface_free_text(surface, &out) }
        guard let bytes = out.text else { return "" }
        return String(decoding: UnsafeRawBufferPointer(start: bytes, count: Int(out.text_len)), as: UTF8.self)
    }
}
