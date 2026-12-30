// Compiled together with PredictedEcho.swift and TerminalOutputBoundary.swift: runs the scenario or the output that
// predicted-echo.test.mjs passes on standard input. Prints the text drawn at the cursor after every step, or whether
// synchronized output may go around each chunk.
import Foundation

struct Step: Decodable {
    /// `type`, `delete`, `enter`, `other`, `screen` or `wait`.
    var kind: String
    var text: String?
    /// On the row from the cursor on.
    var after: String?
    var row: Int?
    /// Seconds since the scenario began.
    var at: Double
}

struct Input: Decodable {
    var steps: [Step]?
    /// Whether a shell reads the keys.
    var shell: Bool?
    /// Print what waits on this device instead of what is drawn.
    var held: Bool?
    /// Base64, one entry for each chunk.
    var output: [String]?
}

func run(_ steps: [Step], shell: Bool, printsHeld: Bool) -> [String] {
    var echo = PredictedEcho()
    echo.holdsLines = shell
    var held = ""
    var screen = PredictedEcho.Screen(row: 0, columns: 20, beforeCursor: "$ ")
    return steps.map { step in
        switch step.kind {
        case "type": if echo.typed(step.text ?? "", on: screen, at: step.at) { held += step.text ?? "" }
        case "delete": if echo.deletedBackward(on: screen, at: step.at) != nil { held.removeLast() }
        case "enter": echo.end(enter: true, at: step.at)
        case "other": echo.end(at: step.at)
        case "screen":
            screen.beforeCursor = step.text ?? ""
            screen.afterCursor = step.after ?? ""
            screen.row = step.row ?? 0
            echo.screenChanged(screen, at: step.at)
        default: _ = echo.expire(at: step.at)
        }
        if !echo.isHolding { held = "" }
        return printsHeld ? held : echo.text
    }
}

func run(_ output: [String]) -> [Bool] {
    var boundary = TerminalOutputBoundary()
    return output.map { boundary.take(Data(base64Encoded: $0) ?? Data()) }
}

let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
let result = try input.steps.map { try JSONEncoder().encode(run($0, shell: input.shell ?? false, printsHeld: input.held ?? false)) } ?? JSONEncoder().encode(run(input.output ?? []))
print(String(decoding: result, as: UTF8.self))
