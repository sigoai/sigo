// Compiled together with PredictedEcho.swift and TerminalOutputBoundary.swift: runs the scenario or the output that
// predicted-echo.test.mjs passes on standard input. Prints the text drawn at the cursor after every step, or whether
// synchronized output may go around each chunk.
import Foundation

struct Step: Decodable {
    /// `type`, `delete`, `other`, `screen` or `wait`.
    var kind: String
    var text: String?
    var row: Int?
    /// Seconds since the scenario began.
    var at: Double
}

struct Input: Decodable {
    var steps: [Step]?
    /// Base64, one entry for each chunk.
    var output: [String]?
}

func run(_ steps: [Step]) -> [String] {
    var echo = PredictedEcho()
    var screen = PredictedEcho.Screen(row: 0, columns: 20, beforeCursor: "$ ")
    return steps.map { step in
        switch step.kind {
        case "type": echo.typed(step.text ?? "", on: screen, at: step.at)
        case "delete": echo.deletedBackward(on: screen, at: step.at)
        case "other": echo.end()
        case "screen":
            screen.beforeCursor = step.text ?? ""
            screen.row = step.row ?? 0
            echo.screenChanged(screen, at: step.at)
        default: _ = echo.expire(at: step.at)
        }
        return echo.text
    }
}

func run(_ output: [String]) -> [Bool] {
    var boundary = TerminalOutputBoundary()
    return output.map { boundary.take(Data(base64Encoded: $0) ?? Data()) }
}

let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
let result = try input.steps.map { try JSONEncoder().encode(run($0)) } ?? JSONEncoder().encode(run(input.output ?? []))
print(String(decoding: result, as: UTF8.self))
